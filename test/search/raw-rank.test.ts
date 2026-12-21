import test from "node:test";
import assert from "node:assert/strict";
import { rankRaw, saleBands, type RawOffer } from "../../server/search/raw-rank.ts";

const offer = (id: string, price: number, patch: Partial<RawOffer> = {}): RawOffer => ({
    id, seller: id, price, shipping: 0, total: price, band: "MP", psa: 5, cgc: 5,
    surface: 2, edges: 2, corners: 2, ...patch
});
const sold = (i: number, price = 40) => ({ id: String(i), price, band: "MP" as const, day: "2026-11-30" });
const asOf = "2026-12-15";
const ids = (rows: RawOffer[]) => rankRaw(rows, []).map(p => p.id);

test("Pichu: the clearer surface at 96 cents more beats the tied PSA offer in any order", () => {
    const pool = [offer("b", 72.99), offer("a", 73.95, { surface: 1, cgc: 5.5 }),
        offer("d", 100), offer("c", 100), offer("e", 101), offer("f", 200)];
    for (let i = 0; i < pool.length; i++) {
        const shuffled = pool.slice(i).concat(pool.slice(0, i));
        assert.deepEqual(ids(shuffled), ["a", "b", "c", "d", "e"]);
        assert.deepEqual(ids(shuffled.reverse()), ["a", "b", "c", "d", "e"]);
    }
});
test("a grade point alone cannot justify double the price, and a small improvement can win", () => {
    const base = offer("base", 10);
    assert.equal(ids([base, offer("over", 20, { psa: 6, cgc: 6 })])[0], "base");
    assert.equal(ids([base, offer("clean", 11, { band: "LP", surface: 1 })])[0], "clean");
});
test("a missing quote, inconsistent total or damage cannot win a sound-copy search", () => {
    const list = [offer("broken", 2, { shipping: null }), offer("sum", 3, { shipping: 5 }),
        offer("crease", 1, { band: "DMG", psa: 3, cgc: 3 }), offer("ok", 20)];
    assert.deepEqual(ids(list), ["ok"]);
    assert.deepEqual(ids([list[0]!, list[1]!]), []);
});
test("shipping counts and a copy cannot support its own replacement price", () => {
    const ranked = rankRaw([offer("a", 10, { shipping: 5, total: 15 }), offer("b", 14),
        offer("c", 12, { seller: "b" }), offer("d", 20), offer("e", 50)], []);
    assert.equal(ranked[0].id, "c");
    assert.deepEqual(ranked[0].alternatives, ["a", "d", "e"]);
    assert.equal(ranked[0].replacement, 15);
    assert.equal(ranked[0].sold, null);
});
test("unseen surfaces don't set a price for clean copies or win a close tie", () => {
    const ranked = rankRaw([offer("blur", 19.5, { surface: null }), offer("clear", 20)], []);
    assert.equal(ranked[0].id, "clear");
    assert.equal(ranked[0].replacement, null);
});
test("fixed-date ungraded sales exclude repeats, unknowns, sparse grades, stale sales and future information", () => {
    const rows = [sold(1,35),sold(2,36),sold(3,40),sold(4,41),sold(5,42),sold(6,500)];
    assert.deepEqual(saleBands([...rows.slice(0,4),sold(1),{...sold(8),band:null},
        {...sold(9),day:"2026-08-10"},{...sold(10),day:"2027-01-01"}], asOf), []);
    const bands = saleBands(rows, asOf);
    assert.deepEqual(bands, saleBands([...rows].reverse(), asOf));
    assert.equal(bands[0].median,40);
    assert.equal(bands[0].count,5);
    const pick = rankRaw([offer("a", 32),offer("b", 35)], bands)[0];
    assert.equal(pick.sold?.median,40);
    assert.equal(pick.replacement,35);
    assert.equal(pick.buyCeiling,35);
});

test("Chansey: major surface damage and grade 2 or 3 copies cannot set value or displace sound options", () => {
    const damaged = [
        offer("worn", 10.82, { band: "HP", psa: 3, cgc: 3.5, surface: 3 }),
        offer("more-worn", 10.86, { band: "HP", psa: 2, cgc: 2.5 }),
        offer("surface", 11.99, { band: "HP", psa: 4, cgc: 4.5, surface: 3 }),
    ];
    const sound = offer("clear", 21, { band: "NM", psa: 8, cgc: 8.5, surface: 0, edges: 0, corners: 0 });
    assert.deepEqual(ids([...damaged, sound, offer("played", 15)]), ["clear", "played"]);
    assert.deepEqual(ids([offer("crease", 1, { band: "DMG" })]), []);
});

test("a repeated listing cannot take two places, and conflicting totals need fresh evidence", () => {
    const a = offer("a", 17), b = offer("b", 18), changed = offer("a", 15);
    assert.deepEqual(ids([a,a,b]), ["a","b"]);
    assert.deepEqual(ids([a,b,changed]), ["b"]);
    assert.deepEqual(ids([changed,b,a]), ["b"]);
});

test("a sale cannot predict itself or another sale on the same day", async () => {
    const { backtestSales } = await import("../../server/search/raw-benchmark.ts");
    const training = [1,2,3,4].map(i => sold(i, 10));
    const extras = [{ ...sold(5, 10), day: "2026-12-01" }, { ...sold(6, 10), day: "2026-12-01" },
        { ...sold(7, 12), day: "2026-12-02" }];
    assert.deepEqual(backtestSales([...training, ...extras, extras[2]!]), [{ estimate: 10, actual: 12, band: "MP" }]);
});

test("condition price ratios support cleaner copies without inventing comparable sales", async () => {
    const { conditionCurve } = await import("../../server/search/raw-rank.ts");
    const items = [offer("played", 5), offer("light", 7, { band: "LP", psa: 6, cgc: 6, surface: 1, edges: 1, corners: 1 })];
    const refs = [{ condition: "LP" as const, price: 10, asOf }, { condition: "MP" as const, price: 6, asOf }];
    const ranked = rankRaw(items, [], 5, conditionCurve(refs, asOf));
    assert.equal(ranked[0].id, "light");
    assert.equal(ranked[0].sold, null);
    assert.equal(ranked[0].buyCeiling, null);
    for (const date of ["2026-11-15", "2026-12-17"]) {
        assert.deepEqual(conditionCurve(refs.map(r => ({...r, asOf:date})), asOf), []);
    }
    assert.deepEqual(conditionCurve([...refs, { ...refs[1]!, price: 50 }], asOf), [refs[0]]);
});

test("Pichu: a tentative near-mint grade from two sleeved views cannot justify the full mint premium", () => {
    const played = offer("played", 73.95, { surface: 0, edges: 1, corners: 1 });
    const clean = offer("sleeve", 117.47, { band: "NM", psa: 8, cgc: 8, surface: 0, corners: 0, edges: 0 });
    const curve = (["NM", "LP", "MP"] as const).map((condition, i) => ({ condition, price: [136.41,100.11,74.61][i]!, asOf }));
    const cautious = rankRaw([played, { ...clean, limitedViews: true }], [], 5, curve);
    assert.equal(cautious[0].id, "played");
    assert.equal(cautious[0].replacement, null);
    assert.equal(cautious[1].band, "NM");
    assert.equal(rankRaw([played, clean], [], 5, curve)[0].id, "sleeve");
});

test("identical frozen evidence yields the same five after a date change and across page order", async () => {
    const { benchmarkRaw } = await import("../../server/search/raw-benchmark.ts");
    const rows = ["d", "e", "a", "c", "f", "b"].map(key => offer(key, 12));
    const expected = ["a", "b", "c", "d", "e"];
    for (const day of ["2026-12-10", "2026-12-11"]) {
        const result = benchmarkRaw(rows, [1,2,3,4,5].map(i => sold(i)), day, expected);
        assert.equal(result.stable, true);
        assert.deepEqual(result.picks.map(p => p.id), expected);
        assert.equal(result.sameFive, true);
    }
});

test("Flareon: a sales-supported LP price constrains the premium even without an MP sales band", () => {
    const pool = [offer("clear", 43.99, { surface: 0 }),
        offer("other", 55.63, { band: "LP", surface: 0, edges: 1, corners: 1, psa: 6, cgc: 6 })];
    const references = [{ condition: "LP", price: 62.72, asOf }, { condition: "MP", price: 39.11, asOf }];
    const sales = [{ band: "LP", median: 42.25, low: 42, high: 49.75, count: 6 }];
    assert.equal(rankRaw(pool, [], 5, references)[0].id, "other");
    assert.equal(rankRaw(pool, sales, 5, references)[0].id, "clear");
});

test("Ditto: two limited views cannot win the full LP premium over a well photographed MP copy", () => {
    const a = offer("played", 21.36, { surface: 1 });
    const b = offer("limited", 32.49, { limitedViews: true, band: "LP", psa: 6, surface: 0, corners: 1, edges: 1 });
    const refs = [{condition:"LP",price:37.68,asOf},{condition:"MP",price:25.08,asOf}];
    assert.equal(rankRaw([a,b], [], 5, refs)[0].id, "played");
    assert.equal(rankRaw([a,{...b,limitedViews:false}], [], 5, refs)[0].id, "limited");
});

test("a duplicate with conflicting optional coverage is excluded in either order", () => {
    const a = offer("one", 10), b = { ...a, limitedViews: true };
    assert.deepEqual(ids([a,b]), []);
    assert.deepEqual(ids([b,a]), []);
});

test("inconsistent transaction rows cannot change holdout results by order", async () => {
    const { backtestSales } = await import("../../server/search/raw-benchmark.ts");
    const rows = [1,2,3,4,5].map(i => sold(i, 10));
    const conflict = [11,20].map(price => ({...sold(6,price), day:"2026-12-02"}));
    assert.deepEqual(backtestSales([...rows,...conflict]), []);
    assert.deepEqual(backtestSales([...rows,...conflict.reverse()]), []);
});

test("Kangaskhan: equally limited photos do not justify discounting only the cleaner copy", () => {
    const cheaper = offer("worn", 4.99, { limitedViews: true, psa: 4, cgc: 4 });
    const clearer = offer("cleaner", 7.68, { limitedViews: true, band: "LP", surface: 1, corners: 1, edges: 1 });
    const refs = [{condition:"LP",price:16,asOf},{condition:"MP",price:10,asOf}];
    assert.equal(rankRaw([cheaper, clearer], [], 5, refs)[0].id, "cleaner");
});

test("a third, losing MP copy cannot flip two equally limited leaders", () => {
    const pool = [offer("worn", 4.99, { limitedViews: true, psa: 4, cgc: 4 }),
        offer("cleaner", 7.68, { limitedViews: true, band: "LP", surface: 1, corners: 1, edges: 1 })];
    const refs = [{condition:"LP",price:16,asOf},{condition:"MP",price:10,asOf}];
    assert.equal(rankRaw([...pool, offer("third", 6.99)], [], 5, refs)[0].id, "cleaner");
});

test("day-only sales are usable the next UTC day, never intraday, including the full 90th day", () => {
    const rows = [1,2,3,4,5].map(soldId => sold(soldId, 12));
    assert.equal(saleBands(rows, "2026-11-30T19:00:00Z").length, 0);
    assert.equal(saleBands(rows, "2026-12-01T00:00:00Z").length, 1);
    assert.equal(saleBands(rows, "2027-02-28T23:59:59Z").length, 1);
    assert.equal(saleBands(rows, "2027-03-01T00:00:00Z").length, 0);
});

test("Bellossom: ranking first is separate from meeting a conservative buy ceiling", async () => {
    const { benchmarkRaw } = await import("../../server/search/raw-benchmark.ts");
    const pool = [offer("leader", 26.49), offer("peer", 29)];
    const sales = [1,2,3,4,5].map(i => sold(i, 24.34));
    const report = benchmarkRaw(pool, sales, asOf, ["leader","missing"]);
    assert.deepEqual(report.absentIncumbents, ["missing"]);
    assert.equal(report.picks[0].id, "leader");
    assert.equal(report.ceilingCheck, "above");
    assert.equal(benchmarkRaw(pool, sales.slice(1), asOf, []).ceilingCheck, "unsupported");
    assert.equal(benchmarkRaw([pool[0]], sales, asOf, []).ceilingCheck, "unsupported");
    assert.equal(benchmarkRaw([offer("leader",22),pool[1]], sales, asOf, []).ceilingCheck, "within");
});
