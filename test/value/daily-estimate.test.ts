import assert from "node:assert/strict";
import { test } from "node:test";
import type { SoldSale, ValueTarget } from "../../shared/market-value.ts";
import type { TitleRead } from "../../server/value/condition.ts";
import { valueCard } from "../../server/value/service.ts";

const today = "2026-12-20";
const lp = { kind: "raw", condition: "LP" } as const;

function sale(id: number, price: number, label = "LP", changes: Partial<SoldSale> = {}): SoldSale {
    return { id, price, title: `Blastoise 2/102 ${label}`, currency: "USD", soldOn: "2026-12-19",
        saleType: "fixed_price", grader: null, grade: null, qualifier: null, variant: "Holofoil",
        attribution: "exact", sellerCountry: "US", url: null, itemId: String(100000000000 + id), ...changes };
}

async function lookup(sales: SoldSale[], target: ValueTarget = lp, reads = new Map<number, TitleRead>()) {
    const paths: string[] = [], batches: number[][] = [];
    let loads = 0;
    const original = structuredClone(sales);
    const value = await valueCard({ catalogId: "pkmnprices-12933", finish: "holo", today, target }, undefined, {
        get: async path => {
            paths.push(path);
            return { id: 12933, name: "Blastoise", number: "2", total_set_number: 102, set: { name: "Base Set" },
                prices: [{ source: "tcgplayer", currency: "USD", variant: "Holofoil", condition: "Lightly Played", market_price: 800 }] };
        },
        sales: { load: async () => { loads++; return { sales, complete: true }; } },
        read: async rows => { batches.push(rows.map(row => row.id)); return { reads, failed: false }; },
    });
    assert.deepEqual(paths, ["/cards/12933?currency=usd"]);
    assert.equal(loads, 1);
    assert.deepEqual(batches, [[...reads.keys()]]);
    assert.deepEqual(sales, original);
    return value;
}

test("the daily estimate uses the chosen raw condition and printing, including the lookup's own title read", async () => {
    const read: TitleRead = { condition: "LP", confidence: 0.8, graded: false, lot: false, altered: false, edition: null };
    const sales = [sale(1, 10), sale(2, 14, "light wear"), sale(3, 50, "NM"), sale(4, 400, "1st Edition LP"),
        sale(5, 80, "LP", { variant: "Reverse Holofoil" })];
    const value = await lookup(sales, lp, new Map([[2, read]]));
    assert.equal(value.estimate.price, 12);
    assert.deepEqual(value.sales.filter(row => row.counted).map(row => row.id), [2, 1]);
    assert.equal(value.conditions.find(row => row.condition === "NM")?.price, 50);
    assert.deepEqual(value.pokescoutDays, [{ date: today, price: 12, evidence: "sales", salesUsed: 2, lastSale: "2026-12-19" }]);
});

test("same-day and future duplicates cannot hide earlier sales from the line or revise its price", async () => {
    const past = sale(1, 10);
    const value = await lookup([past, sale(2, 80, "LP", { soldOn: today, itemId: past.itemId }),
        sale(3, 120, "LP", { soldOn: "2026-12-21" })]);
    assert.deepEqual(value.pokescoutDays, [{ date: today, price: 10, evidence: "sales", salesUsed: 1, lastSale: "2026-12-19" }]);
    // The graph uses a separate copy. The existing headline still sees today's newer sale.
    assert.ok(value.sales.some(row => row.id === 2 && row.counted));
    assert.equal(value.sales.find(row => row.id === 1)?.reason, "duplicate");
});

test("no eligible closed-day sales leaves an empty series despite a current market quote", async () => {
    const value = await lookup([sale(1, 18, "LP", { soldOn: today }), sale(2, 21, "MP")]);
    assert.equal(value.tcgplayer[0]?.price, 800);
    assert.deepEqual(value.pokescoutDays, []);
});

test("Any condition and slab selections do not receive a raw condition estimate", async () => {
    const any = await lookup([sale(1, 10)], { kind: "raw", condition: "any" });
    const slab = await lookup([sale(2, 90, "PSA 8", { grader: "PSA", grade: "8" })],
        { kind: "graded", grader: "PSA", grade: "8", qualifier: null });
    assert.equal(any.estimate.price, 10);
    assert.equal(slab.estimate.price, 90);
    assert.equal(any.pokescoutDays, undefined);
    assert.equal(slab.pokescoutDays, undefined);
});

test("the answer carries our own price for a condition or grade, and none for Any", async () => {
    const own = await lookup([sale(1, 10), sale(2, 14), sale(3, 50, "NM")]);
    assert.deepEqual(own.pokescout, { price: 12, basis: "buy-it-now", salesUsed: 2, lastSale: "2026-12-19", estimated: true, auction: null, market: null });
    // More sales say a Lightly Played copy goes for 12, so one cheaper Near Mint sale can't price Near Mint under it.
    assert.deepEqual(await lookup([sale(1, 12), sale(2, 12), sale(3, 5, "NM")], { kind: "raw", condition: "NM" }).then(({ pokescout }) => [pokescout!.price, pokescout!.alone]), [12, 5]);
    const slab = await lookup([sale(2, 90, "PSA 8", { grader: "PSA", grade: "8" })], { kind: "graded", grader: "PSA", grade: "8", qualifier: null });
    assert.equal(slab.pokescout?.price, 90);
    assert.equal((await lookup([sale(1, 10)], { kind: "raw", condition: "any" })).pokescout, undefined);
    assert.equal((await lookup([sale(3, 50, "NM")])).pokescout, null);
});
