import { test } from "node:test";
import assert from "node:assert/strict";
import { createClosingShares, measureShares, MIN_AUCTIONS, type PrintingSale } from "../../server/auctions/closing-share.ts";
import { DEFAULT_SHARES } from "../../shared/auctions/predict.ts";

// Synthetic sales only.

const TODAY = "2026-12-24", day = (ago: number) => new Date(Date.parse(TODAY) - ago * 86_400_000).toISOString().slice(0, 10);
let id = 0;
const sold = (printing: string, ago: number, price: number, saleType: "auction" | "fixed_price", extra: Partial<PrintingSale["sale"]> = {}): PrintingSale => ({ printing, sale: {
    id: ++id, title: "Test Card 4/82 near mint", price, currency: "USD", soldOn: day(ago), saleType, grader: null, grade: null, qualifier: null, variant: "Holofoil",
    attribution: "exact", sellerCountry: "US", url: null, itemId: String(1000 + id), ...extra } });
/** Cards worth $100 with Buy It Now, each with ten auctions that closed at `close`. */
const market = (cards: number, close: number, extra: Partial<PrintingSale["sale"]> = {}, name = "card") => Array.from({ length: cards }, (_, card) => [
    ...Array.from({ length: 60 }, (_, i) => sold(`${name}-${card}`, 95 + i % 5, 100, "fixed_price", extra)),
    ...Array.from({ length: 60 }, (_, i) => sold(`${name}-${card}`, 11 + i, 100, "fixed_price", extra)),
    ...Array.from({ length: 10 }, (_, i) => sold(`${name}-${card}`, 1 + i, close, "auction", extra)),
]).flat();
const slab = { grader: "PSA", grade: "9", title: "Test Card PSA 9" } as const;

test("slabs and ungraded cards each get the share of worth their own auctions closed at", async () => {
    const shares = await measureShares([...market(12, 80), ...market(12, 92, slab)], TODAY);
    assert.deepEqual([shares.raw.middle, shares.graded.middle], [0.8, 0.92]);
    assert.ok(shares.raw.low <= 0.8 && shares.raw.high >= 0.8);
});

test("too few auctions, or auctions of too few cards, leave the starting shares", async () => {
    assert.ok(9 * 10 < MIN_AUCTIONS);
    assert.deepEqual(await measureShares(market(9, 50), TODAY), DEFAULT_SHARES);
    const few = [...Array.from({ length: 4 }, () => market(3, 50)).flat()];
    assert.deepEqual(await measureShares(few, TODAY), DEFAULT_SHARES);
});

test("an auction is compared with what the card was worth before it ended, never with later sales", async () => {
    const later = Array.from({ length: 12 }, (_, card) => Array.from({ length: 40 }, () => sold(`card-${card}`, 0, 1000, "fixed_price"))).flat();
    assert.equal((await measureShares([...market(12, 80), ...later], TODAY)).raw.middle, 0.8);
});

test("sales that may be of another printing, and qualified grades, don't count", async () => {
    const unsure = market(12, 20, { attribution: "unknown" }), qualified = market(12, 20, { ...slab, qualifier: "OC" });
    assert.deepEqual(await measureShares([...unsure, ...qualified], TODAY), DEFAULT_SHARES);
});

test("a day later a search gets the saved shares at once while new ones are measured for the next", async () => {
    let now = new Date(`${TODAY}T12:00:00Z`), saved: any = null, release = () => {}, rows = market(12, 80);
    let gate: Promise<void> = Promise.resolve();
    const shares = createClosingShares({ sales: async () => { await gate; return rows; }, read: async () => saved, write: async value => { saved = value; }, now: () => now });
    assert.equal((await shares.current()).raw.middle, 0.8);
    now = new Date(now.getTime() + 25 * 3_600_000); rows = market(12, 70);
    gate = new Promise(resolve => { release = resolve; });
    assert.equal((await shares.current()).raw.middle, 0.8, "not kept waiting");
    release();
    for (let i = 0; i < 200 && saved.fit.raw.middle === 0.8; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal((await shares.current()).raw.middle, 0.7);
    // A database that can't be read leaves the last good ones for a week, then the starting shares.
    rows = []; now = new Date(now.getTime() + 3 * 86_400_000);
    assert.equal((await shares.current()).raw.middle, 0.7);
    now = new Date(now.getTime() + 5 * 86_400_000);
    assert.deepEqual(await shares.current(), DEFAULT_SHARES);
});
