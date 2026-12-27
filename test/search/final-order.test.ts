import assert from "node:assert/strict";
import test from "node:test";
import { conditionPrices } from "../../server/search/condition-prices.ts";
import { fillPrices, mostItCanBe, scoreCopy, sound, type Offer } from "../../server/search/final-order.ts";
import { chances } from "../../server/search/likely-worth.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";

type Finding = { area: string; detail: string; severity: string; photoIndices: number[] };
const labels = ["damaged", "damaged", "heavily-played", "moderately-played", "moderately-played", "lightly-played", "near-mint", "near-mint", "near-mint", "near-mint"];
const offer = (id: string, total: number, grade: number, { title = "", label = "", notes = [] as string[], findings = [] as Finding[] } = {}) => ({
    details: { id, title: `Mewtwo 10/102 ${title}`, cardCondition: label || null, conditionNotes: notes },
    review: { conditionAssessment: { condition: labels[grade - 1], grade, findings }, refreshedTerms: { total } },
}) as unknown as Offer;
const usual = fillPrices({ NM: 100 }, false)!;

test("the score is expected value less downside, for each dollar of full cost", () => {
    const prices = { NM: 100, LP: 70, MP: 50, HP: 30, DMG: 10 }, chance = chances(6, null), values = [100, 70, 50, 30, 10];
    const value = values.reduce((sum, price, i) => sum + chance[i]! * price, 0), downside = values.reduce((sum, price, i) => sum + chance[i]! * Math.max(0, 60 - price), 0);
    const scored = scoreCopy(offer("a", 60, 6), prices);
    assert.ok(Math.abs(scored.value - value) < 1e-9 && Math.abs(scored.downside - downside) < 1e-9);
    assert.ok(Math.abs(scored.score - 100 * (value - downside) / 60) < 1e-9);
    assert.equal(scoreCopy(offer("a", 60, 6), prices, 0).score, 100 * scored.value / 60);
});

test("the seller's word, a dent the seller names and writing on the card lower a copy, and praise never raises one", () => {
    const dented = offer("dented", 19, 4, { title: "Has Indent" }), plain = offer("plain", 19.99, 4);
    assert.equal(mostItCanBe(dented), "heavily-played");
    // Mewtwo 10/102, December 26: the cheapest grade 4 led, with "Has Indent" in its own title.
    assert.ok(scoreCopy(dented, usual).score < scoreCopy(plain, usual).score);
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

test("a copy without a grade number counts as most copies in its condition do", () => {
    const bare = offer("a", 20, 8), { grade: _, ...rest } = bare.review.conditionAssessment!;
    const none = { ...bare, review: { ...bare.review, conditionAssessment: { ...rest, grade: null } } } as Offer;
    assert.ok(sound(none));
    assert.equal(scoreCopy(none, usual).score, scoreCopy(bare, usual).score);
});
