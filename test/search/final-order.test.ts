import assert from "node:assert/strict";
import test from "node:test";
import { conditionPrices, copyPrices } from "../../server/search/condition-prices.ts";
import { fillPrices, finalOrder, mostItCanBe, scoreCopy, shownOf, sound, type Offer } from "../../server/search/final-order.ts";
import { copyChances } from "../../server/search/copy-chances.ts";
import { CONDITION_STEP } from "../../shared/pokescout-price.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";

type Word = "damaged" | "heavily-played" | "moderately-played" | "lightly-played" | "near-mint";
type Finding = { area: string; detail: string; severity: string; photoIndices: number[] };
/** What the grader sees on a copy it calls played: whitening on both sides. */
const PLAYED: Finding[] = ["edges", "corners", "back"].map(area => ({ area, detail: "Whitening.", severity: "moderate", photoIndices: [1] }));
const offer = (id: string, total: number, condition: Word, { title = "", label = "", notes = [] as string[], findings = condition === "moderately-played" ? PLAYED : [] } = {}) => ({
    details: { id, title: `Mewtwo 10/102 ${title}`, cardCondition: label || null, conditionNotes: notes },
    review: { conditionAssessment: { condition, findings }, refreshedTerms: { total }, strongGrade: true },
}) as unknown as Offer;
const order = (rows: Offer[], prices: Parameters<typeof scoreCopy>[1] | null = null) => finalOrder(rows, () => prices, false).map(({ row }) => row.details.id);
const usual = fillPrices({ NM: 100 }, false)!;

test("the score is expected value less downside, for each dollar of full cost", () => {
    const prices = { NM: 100, LP: 70, MP: 50, HP: 30, DMG: 10 }, chance = copyChances({ condition: "lightly-played", findings: [] }), values = [100, 70, 50, 30, 10];
    const value = values.reduce((sum, price, i) => sum + chance[i]! * price, 0), downside = values.reduce((sum, price, i) => sum + chance[i]! * Math.max(0, 60 - price), 0);
    const scored = scoreCopy(offer("a", 60, "lightly-played"), prices, false);
    assert.ok(Math.abs(scored.value - value) < 1e-9 && Math.abs(scored.downside - downside) < 1e-9);
    assert.ok(Math.abs(scored.score - 100 * (value - downside) / 60) < 1e-9);
    assert.equal(scoreCopy(offer("a", 60, "lightly-played"), prices, false, 0).score, 100 * scored.value / 60);
});

test("a dearer copy leads only when it is worth that much more, and a high price in the same condition never does", () => {
    // Scyther 10/64, December 26: a moderately played copy at $53.99 came third, above one at $16.36.
    assert.deepEqual(order([offer("dear", 53.99, "moderately-played"), offer("cheap", 16.36, "moderately-played"), offer("clean", 64.99, "near-mint")], fillPrices({ NM: 60 }, false)), ["cheap", "clean", "dear"]);
    assert.deepEqual(order([offer("cheap", 16.36, "moderately-played"), offer("clean", 25, "near-mint")], fillPrices({ NM: 60 }, false)), ["clean", "cheap"]);
});

test("the seller's word, a dent the seller names and writing on the card lower a copy, and praise never raises one", () => {
    const dented = offer("dented", 19, "moderately-played", { title: "Has Indent" }), plain = offer("plain", 19.99, "moderately-played");
    assert.equal(mostItCanBe(dented), "heavily-played");
    // Mewtwo 10/102, December 26: the cheapest grade 4 led, with "Has Indent" in its own title.
    assert.deepEqual(order([dented, plain], usual), ["plain", "dented"]);
    assert.equal(mostItCanBe(offer("a", 20, "near-mint", { title: "LP" })), "lightly-played");
    assert.equal(mostItCanBe(offer("a", 20, "moderately-played", { label: "Heavily played (Poor)" })), "heavily-played");
    assert.equal(scoreCopy(offer("a", 20, "moderately-played", { title: "Near Mint!" }), usual, false).score, scoreCopy(offer("a", 20, "moderately-played"), usual, false).score);
    const note = (detail: string, severity = "moderate") => offer("a", 20, "moderately-played", { findings: [{ area: "front", detail, severity, photoIndices: [1] }] });
    for (const detail of ["Dark pen-like writing crosses the lower logo.", "A handwritten letter D is on the front.", "Blue ink mark on the back border.",
        // Scyther 10/64, December 26: the same letter, in another reading of the same photos.
        "A dark D-shaped marking interrupts the yellow border at the lower left."]) {
        assert.equal(mostItCanBe(note(detail)), "damaged", detail);
        assert.equal(sound(note(detail)), false, detail);
    }
    for (const detail of ["No writing is visible.", "A conspicuous white L-shaped abrasion interrupts the printing.", "Black writing may be on the sleeve.", "A scuff breaks the blue ink near the border."]) assert.equal(mostItCanBe(note(detail)), null, detail);
});

const marked = (copy: Offer, marks: object) => ({ ...copy, review: { ...copy.review, ...marks } }) as Offer;
const points = (copy: Offer) => scoreCopy(copy, usual, false).score;
test("the grader's own word counts, not one our rules changed, and no PSA or CGC number moves a copy", () => {
    const clean = offer("a", 60, "near-mint"), assessment = clean.review.conditionAssessment!;
    const lowered = marked(offer("a", 60, "moderately-played"), { readAssessment: assessment });
    assert.equal(points(lowered), points(clean));
    // The seller's word still holds it there.
    assert.ok(points(marked(lowered, { photoAssessment: assessment })) < points(clean));
    for (const grade of [1, 10, null]) assert.equal(points(marked(clean, { conditionAssessment: { ...assessment, grade, cgcGrade: grade } })), points(clean));
    for (const grade of [1, 10, null]) assert.equal(sound(marked(clean, { conditionAssessment: { ...assessment, grade } })), true);
});

test("a copy whose corners or back nobody could see never counts as a proven clean one", () => {
    const hidden = (word: Word) => points(marked(offer("a", 60, word), { cautiousGrade: true })), seen = points(offer("a", 60, "near-mint"));
    assert.ok(hidden("near-mint") < seen);
    assert.ok(hidden("moderately-played") <= hidden("near-mint") && hidden("heavily-played") <= hidden("moderately-played"));
    // The place kept for the best clean copy goes to one whose photos show all of it.
    const worn = [1, 2, 3, 4, 5].map(n => offer(`worn${n}`, 20 + n, "moderately-played"));
    const five = shownOf([...worn, marked(offer("hidden", 190, "near-mint"), { cautiousGrade: true }), offer("clean", 200, "near-mint")], 5).map(row => row.details.id);
    assert.ok(five.includes("clean") && !five.includes("hidden"));
});

test("one of several for sale comes after every sound copy", () => {
    const several = offer("several", 5, "near-mint");
    several.details.copies = 3;
    assert.deepEqual(order([several, offer("one", 90, "moderately-played")], usual), ["one", "several"]);
});

test("a damaged copy comes after every sound one, and a copy with a crease does too", () => {
    const creased = offer("creased", 5, "heavily-played", { findings: [{ area: "front", detail: "A crease crosses the front.", severity: "major", photoIndices: [1] }] });
    assert.deepEqual(order([offer("damaged", 1, "damaged"), creased, offer("dear", 200, "near-mint"), offer("worn", 60, "heavily-played")], usual).slice(0, 2).sort(), ["dear", "worn"]);
    assert.deepEqual(order([offer("damaged", 90, "damaged"), creased], usual), ["creased", "damaged"], "with nothing sound, the best of them still leads");
});

test("the same facts give the same order, whatever order they arrive in", () => {
    const rows = ["c", "a", "d", "b"].map(id => offer(id, 32, "near-mint"));
    assert.deepEqual(order(rows), ["a", "b", "c", "d"]);
    assert.deepEqual(order([...rows].reverse()), ["a", "b", "c", "d"]);
});

test("a copy without a price never moves the others or changes their scores", () => {
    // On this card's own prices the clean one leads. The usual gaps alone would put the $30 one first.
    const own = fillPrices({ NM: 100, LP: 95, MP: 90, HP: 20 }, false)!, rows = [offer("a", 44.99, "moderately-played"), offer("b", 30, "heavily-played"), offer("c", 70, "near-mint")], unknown = offer("unknown", 33, "lightly-played");
    const priced = finalOrder(rows, () => own, false), mixed = finalOrder([...rows, unknown], row => row === unknown ? null : own, false);
    assert.notDeepEqual(order(rows), priced.map(({ row }) => row.details.id));
    assert.deepEqual(mixed.filter(({ row }) => row !== unknown), priced);
});

test("a copy without a price counts as the least valuable printing in the search, and the usual gaps stand in only when no copy has one", () => {
    const first = fillPrices({ NM: 300 }, false)!, rows = [offer("first", 90, "near-mint"), offer("unlimited", 60, "near-mint"), offer("unknown", 60, "near-mint")];
    const scored = Object.fromEntries(finalOrder(rows, ({ details: { id } }) => id === "first" ? first : id === "unlimited" ? usual : null, false).map(({ row, score }) => [row.details.id, score]));
    assert.equal(scored.unknown, scored.unlimited);
    assert.deepEqual(finalOrder(rows, () => null, false).map(({ downside, row, score }) => [row.details.id, score, downside > 0]),
        order(rows).map(id => [id, scoreCopy(rows.find(row => row.details.id === id)!, CONDITION_STEP, false, 0).score, true]));
});

test("a copy whose likely condition has no price comes after every sound one that has one, and moves none of them", () => {
    // An original whose near mint sales can't be told from its reprint's: only the played ones have a price.
    const known = { MP: 1700, HP: 1300, DMG: 900 }, rows = [offer("dear", 2600, "moderately-played"), offer("fair", 1650, "moderately-played")], clean = offer("clean", 120, "near-mint"), damaged = offer("damaged", 100, "damaged");
    const ranked = finalOrder([damaged, clean, ...rows], () => known, false);
    assert.deepEqual(ranked.map(({ row }) => row.details.id), ["fair", "dear", "clean", "damaged"]);
    assert.deepEqual(ranked.slice(0, 2), finalOrder(rows, () => known, false));
    assert.ok(shownOf(ranked.map(({ row }) => row), 5).includes(clean), "it is still shown");
    assert.equal(finalOrder([clean], () => known, false).length, 1);
    // An unknown edition can't borrow a price from a printing that has none for that condition.
    const unknown = offer("unknown", 110, "near-mint");
    assert.deepEqual(finalOrder([unknown, ...rows], row => row === unknown ? null : known, false).map(({ row }) => row.details.id), ["fair", "dear", "unknown"]);
});

test("a copy never borrows a 1st Edition's price", () => {
    const first = fillPrices({ NM: 900 }, false)!, looked = new Map([["first-edition|holo", first], ["unlimited|holo", null]]);
    assert.deepEqual(copyPrices("first-edition|holo", looked, "any"), first);
    assert.deepEqual(copyPrices("unlimited|holo", looked, "any"), {}, "its own printing has no price");
    assert.deepEqual(copyPrices(undefined, new Map([["first-edition|holo", first]]), "any"), {}, "it may well be the other edition");
    assert.equal(copyPrices(undefined, new Map([["first-edition|holo", first]]), "first-edition"), null);
    // Unlimited has no price here, so a copy of unknown edition has none either, however cheap it looks beside a 1st Edition.
    const key: Record<string, string | undefined> = { first: "first-edition|holo", plain: "unlimited|holo", unknown: undefined };
    const ranked = finalOrder([offer("plain", 60, "near-mint"), offer("unknown", 50, "near-mint"), offer("first", 880, "near-mint")], ({ details: { id } }) => copyPrices(key[id], looked, "any"), false);
    assert.deepEqual(ranked.map(({ row }) => row.details.id), ["first", "unknown", "plain"]);
});

test("the five hold the best clean copy and the best worn one that costs less, in the order of all", () => {
    const worn = [1, 2, 3, 4, 5].map(n => offer(`worn${n}`, 20 + n, "moderately-played")), clean = offer("clean", 200, "near-mint");
    const ranked = finalOrder([...worn, clean], () => usual, false).map(({ row }) => row);
    assert.deepEqual(shownOf(ranked, 5).map(row => row.details.id), ["worn1", "worn2", "worn3", "worn4", "clean"]);
    const best = finalOrder([1, 2, 3, 4, 5].map(n => offer(`clean${n}`, 50 + n, "near-mint")).concat(offer("worn", 49, "moderately-played")), () => usual, false).map(({ row }) => row);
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
    assert.deepEqual([prices, asked.length], [{ NM: 50, LP: 35.5 }, 1], "a condition without a price stays without one");
    assert.equal(await conditionPrices({ ...criteria, finish: "any" }, criteria, undefined, deps), null);
});

