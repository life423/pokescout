import test from "node:test";
import assert from "node:assert/strict";
import { createMemorySalesRepository } from "../../server/db/sales-repository.ts";
import { keepSales, keepTitleRead, saleRow, savedTitleReads, SALE_SOURCE } from "../../server/value/sales-db.ts";
import { createSalesStore } from "../../server/value/sales-store.ts";
import { createTitleReader, type TitleRead } from "../../server/value/condition.ts";
import type { SoldSale } from "../../shared/market-value.ts";

const sale = (id: number, extra: Partial<SoldSale> = {}): SoldSale => ({ id, title: `Charizard 4/102 Holo ${id}`, price: 412.5, currency: "USD", soldOn: "2026-12-18", saleType: "auction",
    grader: null, grade: null, qualifier: null, variant: "Holofoil", attribution: "exact", sellerCountry: "US", url: `https://www.ebay.com/itm/1${id}`, itemId: `1${id}`, ...extra });
const read: TitleRead = { condition: "LP", confidence: 0.9, graded: false, lot: false, altered: false, edition: null };

test("each sale becomes one sold_sales row keyed by PKMNPrices' id, in whole cents", () => {
    const row = saleRow(12927, sale(7, { grader: "PSA", grade: "9" }));
    assert.deepEqual([row.printingId, row.source, row.sourceSaleId, row.priceCents, row.isSlab, row.grade], ["pkmnprices-12927:Holofoil", SALE_SOURCE, "7", 41250, true, 9]);
    assert.equal(saleRow(12927, sale(8, { variant: null })).printingId, "pkmnprices-12927");
});

test("sales read from PKMNPrices are kept in the database, each once, and a bad one doesn't sink the rest", async () => {
    const db = createMemorySalesRepository();
    await keepSales(12927, [sale(1), sale(2), sale(3, { currency: "usd$" })], () => db);
    assert.deepEqual((await db.getSalesForPrinting("pkmnprices-12927:Holofoil")).map(row => row.sourceSaleId).sort(), ["1", "2"]);
    await keepSales(12927, [], () => { throw new Error("not asked"); });

    // The store sends the sales the database hasn't taken; while it's down they stay pending, and once taken they aren't sent again.
    const kept: number[][] = [];
    let up = false;
    const page = (ids: number[]) => ({ data: ids.map(id => ({ id, title: `Charizard 4/102 ${id}`, price: 300, currency: "USD", sold_at: "2026-12-18", variant: "Holofoil",
        ingested_at: `2026-12-18T0${id % 10}:00:00Z`, listing_url: `https://www.ebay.com/itm/${100000000000 + id}` })), next_cursor: null });
    let ids = [1, 2];
    const saved = new Map<string, unknown>();
    let now = Date.parse("2026-12-18T12:00:00Z");
    const store = createSalesStore({ get: async () => page(ids), store: { read: async key => saved.get(key) as never ?? null, write: async (key, value) => { saved.set(key, value); } },
        now: () => now, keep: async (_card: number, sales: readonly SoldSale[]) => { kept.push(sales.map(item => item.id).sort()); return up; } });
    const query = { cardId: 12927, variant: "Holofoil", target: { kind: "raw", condition: "any" } } as const;
    const settle = () => new Promise<void>(resolve => setImmediate(resolve));
    await store.load(query); await settle();
    ids = [3];
    now += 13 * 3_600_000;
    up = true;
    await store.load(query); await settle();
    await store.load(query); await settle();
    assert.deepEqual(kept, [[1, 2], [1, 2, 3]], "down: 1 and 2 stay pending; back up: all three go once, then nothing");
});

test("title reads are kept in the database and found there before the model is asked", async () => {
    const db = createMemorySalesRepository();
    await keepTitleRead(5, "title-read-v1", read, () => db);
    assert.deepEqual(await savedTitleReads([5, 6], () => db), new Map([[5, read]]));
    assert.deepEqual(await savedTitleReads([5], () => undefined), new Map());

    const asked: string[] = [], written: string[] = [];
    let record: Record<string, TitleRead> | null = null;
    const reader = createTitleReader({ ask: async titles => { asked.push(...titles.map(item => item.id)); return { sales: titles.map(item => ({ id: item.id, ...read })) }; },
        read: async keys => keys.map(() => null), load: async () => record, save: async (_card, value) => { record = value; written.push(...Object.keys(value)); }, recall: ids => savedTitleReads(ids, () => db), keep: (id, value) => keepTitleRead(id, "title-read-v1", value, () => db) });
    const { reads } = await reader([{ id: 5, title: "Charizard LP" }, { id: 6, title: "Charizard" }], undefined, { cardId: 12927 });
    assert.deepEqual(asked, ["6"]);
    assert.equal(reads.size, 2);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.ok(await db.getSaleCheck(SALE_SOURCE, "6", "condition"));
});

test("a database that doesn't answer in time leaves the title reads to the model", async t => {
    t.mock.timers.enable({ apis: ["Date", "setTimeout"], now: 10000 });
    const slow = { ...createMemorySalesRepository(), getSaleChecks: () => new Promise<never>(() => {}) };
    let done = false;
    const result = savedTitleReads([1], () => slow as never).then(value => { done = true; return value; });
    t.mock.timers.tick(2999);
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(done, false);
    t.mock.timers.tick(1);
    assert.deepEqual(await result, new Map());
});

test("a title read the database hasn't taken is sent again when next used, and marked once it lands", async () => {
    const store = new Map<string, unknown>([["9", read]]);
    let up = false;
    const sent: number[] = [];
    const reader = createTitleReader({ ask: async () => { throw new Error("not asked"); }, read: async keys => keys.map(() => null), load: async () => Object.fromEntries(store) as never,
        save: async (_card, value) => { for (const [id, item] of Object.entries(value)) store.set(id, item); }, recall: async () => new Map(), keep: async id => { sent.push(id); return up; } });
    const settle = () => new Promise<void>(resolve => setImmediate(resolve));
    await reader([{ id: 9, title: "Charizard LP" }], undefined, { cardId: 1 }); await settle();
    assert.equal((store.get("9") as { mirrored?: boolean }).mirrored, undefined, "down: still pending");
    up = true;
    await reader([{ id: 9, title: "Charizard LP" }], undefined, { cardId: 1 }); await settle();
    assert.equal((store.get("9") as { mirrored?: boolean }).mirrored, true);
    await reader([{ id: 9, title: "Charizard LP" }], undefined, { cardId: 1 }); await settle();
    assert.deepEqual(sent, [9, 9], "once taken, not sent again");
});

test("a database outage followed by a top-up of more than a full read never drops a sale the database hasn't taken", async () => {
    const kept: number[][] = [];
    let up = false, ids = [1];
    // Each page is 20 sales; more than a top-up reads (3 pages) means a next cursor is still there after the third.
    const row = (id: number) => ({ id, title: `Charizard 4/102 ${id}`, price: 300, currency: "USD", sold_at: "2026-12-18", variant: "Holofoil",
        ingested_at: new Date(Date.parse("2026-12-18T00:00:00Z") + id * 1000).toISOString(), listing_url: `https://www.ebay.com/itm/${100000000000 + id}` });
    const get = async (path: string) => {
        const page = Number(new URL(path, "https://x").searchParams.get("cursor") ?? 0);
        return { data: ids.slice(page * 20, page * 20 + 20).map(row), pagination: { has_more: ids.length > (page + 1) * 20, next_cursor: String(page + 1) } };
    };
    const saved = new Map<string, unknown>();
    let now = Date.parse("2026-12-18T12:00:00Z");
    const store = createSalesStore({ get: get as never, store: { read: async key => saved.get(key) as never ?? null, write: async (key, value) => { saved.set(key, value); } },
        now: () => now, keep: async (_card: number, sales: readonly SoldSale[]) => { kept.push(sales.map(item => item.id).sort((a, b) => a - b)); return up; } });
    const query = { cardId: 12927, variant: "Holofoil", target: { kind: "raw", condition: "any" } } as const;
    const settle = () => new Promise<void>(resolve => setImmediate(resolve));
    await store.load(query); await settle();
    ids = Array.from({ length: 100 }, (_, index) => 1000 + index);
    now += 13 * 3_600_000;
    const topped = await store.load(query); await settle();
    assert.ok(topped.sales.some(sale => sale.id === 1), "the sale the database missed stays held");
    up = true;
    now += 13 * 3_600_000;
    ids = [];
    await store.load(query); await settle();
    assert.ok(kept.at(-1)!.includes(1), "and it reaches the database once it's back");
    await store.load(query); await settle();
    const last = kept.length;
    now += 13 * 3_600_000;
    await store.load(query); await settle();
    assert.equal(kept.length, last, "nothing left pending");
});
