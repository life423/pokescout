import assert from "node:assert/strict";
import test from "node:test";
import { conditionPrices, pricesFromSales } from "../../server/search/condition-prices.ts";
import { fillPrices, finalOrder, mostItCanBe, scoreCopy, settled, shownOf, sound, type Offer } from "../../server/search/final-order.ts";
import { chances } from "../../server/search/likely-worth.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";

type Finding = { area: string; detail: string; severity: string; photoIndices: number[] };
const labels = ["damaged", "damaged", "heavily-played", "moderately-played", "moderately-played", "lightly-played", "near-mint", "near-mint", "near-mint", "near-mint"];
const offer = (id: string, total: number, grade: number, { title = "", label = "", notes = [] as string[], findings = [] as Finding[] } = {}) => ({
    details: { id, title: `Mewtwo 10/102 ${title}`, cardCondition: label || null, conditionNotes: notes },
    review: { conditionAssessment: { condition: labels[grade - 1], grade, findings }, refreshedTerms: { total } },
}) as unknown as Offer;
const order = (rows: Offer[], prices: Parameters<typeof scoreCopy>[1] | null = null) => finalOrder(rows, () => prices, false).map(({ row }) => row.details.id);
const usual = fillPrices({ NM: 100 }, false)!;

test("the score is expected value less downside, for each dollar of full cost", () => {
    const prices = { NM: 100, LP: 70, MP: 50, HP: 30, DMG: 10 }, chance = chances(6, null), values = [100, 70, 50, 30, 10];
    const value = values.reduce((sum, price, i) => sum + chance[i]! * price, 0), downside = values.reduce((sum, price, i) => sum + chance[i]! * Math.max(0, 60 - price), 0);
    const scored = scoreCopy(offer("a", 60, 6), prices);
    assert.ok(Math.abs(scored.value - value) < 1e-9 && Math.abs(scored.downside - downside) < 1e-9);
    assert.ok(Math.abs(scored.score - 100 * (value - downside) / 60) < 1e-9);
    assert.equal(scoreCopy(offer("a", 60, 6), prices, 0).score, 100 * scored.value / 60);
});

test("a dearer copy leads only when it is worth that much more, and a high price in the same condition never does", () => {
    // Scyther 10/64, December 26: a moderately played copy at $53.99 came third, above one at $16.36.
    assert.deepEqual(order([offer("dear", 53.99, 5), offer("cheap", 16.36, 5), offer("clean", 64.99, 8)], fillPrices({ NM: 60 }, false)), ["cheap", "clean", "dear"]);
    assert.deepEqual(order([offer("cheap", 16.36, 4), offer("clean", 25, 9)], fillPrices({ NM: 60 }, false)), ["clean", "cheap"]);
});

test("the seller's word, a dent the seller names and writing on the card lower a copy, and praise never raises one", () => {
    const dented = offer("dented", 19, 4, { title: "Has Indent" }), plain = offer("plain", 19.99, 4);
    assert.equal(mostItCanBe(dented), "heavily-played");
    // Mewtwo 10/102, December 26: the cheapest grade 4 led, with "Has Indent" in its own title.
    assert.deepEqual(order([dented, plain], usual), ["plain", "dented"]);
    assert.equal(mostItCanBe(offer("a", 20, 8, { title: "LP" })), "lightly-played");
    assert.equal(mostItCanBe(offer("a", 20, 5, { label: "Heavily played (Poor)" })), "heavily-played");
    assert.equal(scoreCopy(offer("a", 20, 5, { title: "Near Mint!" }), usual).score, scoreCopy(offer("a", 20, 5), usual).score);
    const note = (detail: string, severity = "moderate") => offer("a", 20, 5, { findings: [{ area: "front", detail, severity, photoIndices: [1] }] });
    for (const detail of ["Dark pen-like writing crosses the lower logo.", "A handwritten letter D is on the front.", "Blue ink mark on the back border.",
        // Scyther 10/64, December 26: the same letter, in another reading of the same photos.
        "A dark D-shaped marking interrupts the yellow border at the lower left."]) {
        assert.equal(mostItCanBe(note(detail)), "damaged", detail);
        assert.equal(sound(note(detail)), false, detail);
    }
    for (const detail of ["No writing is visible.", "A conspicuous white L-shaped abrasion interrupts the printing.", "Black writing may be on the sleeve.", "A scuff breaks the blue ink near the border."]) assert.equal(mostItCanBe(note(detail)), null, detail);
});

test("a strong grade counts with the wear it names, and a cautious one is not taken for a clean card", () => {
    const row = (marks: object) => { const copy = offer("a", 20, 4); return { ...copy, review: { ...copy.review, ...marks } } as Offer; };
    const score = (marks: object) => scoreCopy(row(marks), usual).score;
    assert.notEqual(score({ strongGrade: true }), score({}));
    assert.equal(score({ strongGrade: true, cautiousGrade: true }), score({}));
});

test("a damaged copy comes after every sound one, and a copy with a crease does too", () => {
    const creased = offer("creased", 5, 3, { findings: [{ area: "front", detail: "A crease crosses the front.", severity: "major", photoIndices: [1] }] });
    assert.deepEqual(order([offer("damaged", 1, 1), creased, offer("dear", 200, 7), offer("worn", 60, 3)], usual).slice(0, 2).sort(), ["dear", "worn"]);
    assert.deepEqual(order([offer("damaged", 90, 1), creased], usual), ["creased", "damaged"], "with nothing sound, the best of them still leads");
});

test("the same facts give the same order, whatever order they arrive in", () => {
    const rows = ["c", "a", "d", "b"].map(id => offer(id, 32, 7));
    assert.deepEqual(order(rows), ["a", "b", "c", "d"]);
    assert.deepEqual(order([...rows].reverse()), ["a", "b", "c", "d"]);
});

test("one copy without a price puts every copy on the usual gaps, so none is judged on another scale", () => {
    const rows = [offer("a", 40, 5), offer("b", 70, 8)];
    const mixed = finalOrder(rows, row => row.details.id === "a" ? usual : null, false), none = finalOrder(rows, () => null, false);
    assert.deepEqual(mixed.map(row => [row.row.details.id, row.score]), none.map(row => [row.row.details.id, row.score]));
});

test("the five hold the best clean copy and the best worn one that costs less, in the order of all", () => {
    const worn = [1, 2, 3, 4, 5].map(n => offer(`worn${n}`, 20 + n, 4)), clean = offer("clean", 200, 8);
    const ranked = finalOrder([...worn, clean], () => usual, false).map(({ row }) => row);
    assert.deepEqual(shownOf(ranked, 5).map(row => row.details.id), ["worn1", "worn2", "worn3", "worn4", "clean"]);
    const best = finalOrder([1, 2, 3, 4, 5].map(n => offer(`clean${n}`, 50 + n, 8)).concat(offer("worn", 49, 4)), () => usual, false).map(({ row }) => row);
    assert.deepEqual(shownOf(best, 5).map(row => row.details.id), ["clean1", "clean2", "clean3", "clean4", "worn"]);
    assert.deepEqual(shownOf(best, 1).map(row => row.details.id), ["clean1"]);
    assert.deepEqual(shownOf([], 5), []);
});

test("a missing price follows from the nearest condition, and a worn copy is never priced above a cleaner one", () => {
    assert.equal(fillPrices({}, false), null);
    assert.deepEqual(fillPrices({ NM: 100, MP: 60 }, false), { NM: 100, LP: 68, MP: 60, HP: 60 * .38 / .52, DMG: 60 * .29 / .52 });
    assert.deepEqual(Object.values(fillPrices({ NM: 50, LP: 70 }, true)!).slice(0, 2), [50, 50]);
});

test("a card's own prices come from its one price record, and an open finish has none", async () => {
    const criteria = parseCardSearch({ name: "Pichu", number: "12/111", set: "Neo Genesis", grader: "raw", edition: "unlimited", finish: "holo" }), asked: unknown[] = [];
    const deps = { catalog: async () => ({ status: "matched", truncated: false, candidates: [{ provider: "PKMNPrices", catalogId: "pkmnprices-7", name: "Pichu", number: "12/111", set: "Neo Genesis", year: 2000, finishes: ["holo"], sourceUrl: "" }] }),
        value: async (request: unknown) => { asked.push(request); return { everyCondition: { NM: { price: 50 }, LP: { price: 35.5 } } }; } } as unknown as Parameters<typeof conditionPrices>[3];
    const prices = await conditionPrices(criteria, criteria, undefined, deps);
    assert.deepEqual([prices!.NM, prices!.LP, asked.length], [50, 35.5, 1]);
    assert.equal(await conditionPrices({ ...criteria, finish: "any" }, criteria, undefined, deps), null);
});

test("without that record, five sales that name their condition set the scale, and fewer say nothing", () => {
    const sales = [100, 68, 52, 110, 90].map((price, i) => ({ price, condition: (["NM", "LP", "MP", "NM", "NM"] as const)[i], saleType: "fixed_price" }));
    const market = (rows: unknown[]) => ({ sales: rows }) as Parameters<typeof pricesFromSales>[0];
    assert.ok(Math.abs(pricesFromSales(market(sales), false)!.NM - 100) < 1e-9);
    assert.equal(pricesFromSales(market(sales.slice(1)), false), null);
    assert.equal(pricesFromSales(market(sales.map(sale => ({ ...sale, condition: null }))), false), null);
    assert.equal(pricesFromSales(undefined, false), null);
});

test("on the line between two conditions the one chosen in eBay's box decides, and nowhere else", () => {
    // Andrew, December 26: "if they are on the line we go with what the seller checked on the ebay listing box".
    const line = { chances: [0.4, 0.38, 0.12, 0.06, 0.04], sure: [0.6, 1, 1, 1] }, near = (got: number[], want: number[]) => got.forEach((chance, i) => assert.ok(Math.abs(chance - want[i]!) < 1e-9, `${got}`));
    near(settled(line, "Near mint or better"), [0.78, 0, 0.12, 0.06, 0.04]);
    near(settled(line, "Lightly played (Excellent)"), [0, 0.78, 0.12, 0.06, 0.04]);
    // Neither of the two, or nothing chosen.
    for (const box of ["Moderately played (Very good)", "Ungraded", null]) near(settled(line, box), line.chances);
    // Measured as clearly one of them, never measured, or two conditions that aren't neighbors.
    near(settled({ ...line, sure: [0.97, 1, 1, 1] }, "Lightly played (Excellent)"), line.chances);
    near(settled({ ...line, sure: null }, "Near mint or better"), line.chances);
    near(settled({ chances: [0.4, 0.1, 0.38, 0.08, 0.04], sure: [0.6, 0.5, 0.6, 1] }, "Near mint or better"), [0.4, 0.1, 0.38, 0.08, 0.04]);
});

test("a copy sold as lightly played that surely looks near mint ranks above other lightly played ones, never as near mint", () => {
    const strong = (copy: Offer) => ({ ...copy, review: { ...copy.review, strongGrade: true } }) as Offer, light = { label: "Lightly played (Excellent)" };
    const better = strong(offer("better", 71, 9, light)), other = strong(offer("other", 69, 5, { ...light, findings: [{ area: "edges", detail: "Whitening along the back edges.", severity: "moderate", photoIndices: [1] }] })), clean = strong(offer("clean", 71, 9)), prices = { NM: 100, LP: 70, MP: 66, HP: 60, DMG: 50 };
    assert.ok(scoreCopy(other, prices).score > scoreCopy(better, prices).score, "as lightly played copies the cheaper one wins");
    assert.deepEqual(order([other, better], prices), ["better", "other"]);
    assert.deepEqual(order([other, better, clean], prices), ["clean", "better", "other"]);
    assert.deepEqual(order([other, strong(offer("better", 140, 9, light))], prices), ["other", "better"], "not at any price");
    // Latias & Latios-GX 170/181, December 26: $2,800 for an 8 was judged a worse buy than $2,425 for a 7, both sold as lightly played.
    assert.deepEqual(order([strong(offer("dear", 2800, 8, light)), strong(offer("cheap", 2425.03, 7, light))], fillPrices({ NM: 2700 }, true)), ["cheap", "dear"]);
    // One that costs less but was sold as moderately played stays where it is.
    const played = strong(offer("played", 40, 8, { label: "Moderately played (Very good)" }));
    assert.deepEqual(order([played, better], prices), ["played", "better"]);
});
