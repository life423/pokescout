import assert from "node:assert/strict";
import test from "node:test";
import { matchesRawCondition, type RawCondition } from "../../shared/card-search.ts";
import { decideCondition, severity, worseThan } from "../../shared/condition-decision.ts";
import { withinSellerCeiling } from "../../shared/condition-wording.ts";
import { supportedQuality, withDelivery } from "../../shared/deals.ts";
import type { AiCardCondition, ConditionAssessment, ListingReview } from "../../shared/listing-review.ts";
import { gradeListingPhotos } from "../../server/grading/photo-grade.ts";
import { forListing, rawOffer } from "../../server/search/deal-evaluation.ts";
import { observedCrease, validateConditionAssessment } from "../../server/search/listing-condition.ts";
import { normalizeSavedCondition } from "../../server/search/review-context.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";

// The rules for the condition of an ungraded copy: the photos decide, eBay's box settles a copy on the line between two neighboring
// conditions, the seller's word is the most a copy can be, and a PSA or CGC number counts for nothing.

type Finding = ConditionAssessment["findings"][number];
const BOX = { "near-mint": "Near mint or better", "lightly-played": "Lightly played (Excellent)", "moderately-played": "Moderately played (Very good)", "heavily-played": "Heavily played (Poor)" } as const;
const GROUPS = ["near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"] as const;
const NUMBERS = [null, 1, 6, 7, 10].flatMap(grade => [undefined, null, 1, 9.5].map(cgcGrade => ({ grade, cgcGrade })));
const finding = (area: Finding["area"], detail: string, severity: Finding["severity"] = "none-visible", photoIndices = [1, 2]): Finding => ({ area, detail, severity, photoIndices });
const clean = [finding("front", "Clean front.", "none-visible", [1]), finding("back", "Clean back.", "none-visible", [2]), finding("corners", "Sharp corners."), finding("edges", "Clean edges."), finding("surface", "Clean surface.")];
const reading = (condition: AiCardCondition | null, more: Partial<ConditionAssessment> = {}): ConditionAssessment => ({ condition, grade: 6, cgcGrade: 6.5, summary: "Light wear.", confidence: "medium",
    coverage: { front: true, back: true, surface: true }, findings: clean, ...more });
const checked = (answer: ConditionAssessment) => validateConditionAssessment(answer, 2, [], "search");
const raw = (condition: RawCondition = "any") => ({ name: "Pikachu", grader: "raw" as const, condition });
/** A copy as it is kept after its photo check: the AI's own answer, and what our rules made of it. */
function saved(answer: ConditionAssessment, title = "Pikachu 58/102 Base Set", condition?: string, more: Partial<ListingReview> = {}): ListingReview {
    return { listingId: "v1|120000000001|0", photos: [{ index: 1, url: "https://i.ebayimg.com/1" }, { index: 2, url: "https://i.ebayimg.com/2" }], verdict: "likely-match", eligibleForComparison: true, warnings: [], remainingQuestions: [],
        strongGrade: true, conditionAssessment: answer, readAssessment: answer, listingSnapshot: { title, condition },
        refreshedTerms: { price: 20, shipping: 0, total: 20, availability: "ACTIVE", seller: { username: "one" } }, ...more } as unknown as ListingReview;
}
const conditionOf = (review: ListingReview) => review.conditionAssessment!.condition;

test("[critical:condition] a PSA or CGC number changes nothing about an ungraded copy", async () => {
    for (const seen of ["mint", ...GROUPS] as const) for (const label of [undefined, ...Object.values(BOX)]) for (const filter of ["any", "lightly-played", "near-mint", "lightly-played-or-better"] as const) {
        const outcomes = new Set(NUMBERS.map(numbers => {
            const { cgcGrade, ...rest } = reading(seen, { closeTo: seen === "near-mint" ? "lightly-played" : null }), answer = { ...rest, grade: numbers.grade, ...(numbers.cgcGrade !== undefined && { cgcGrade: numbers.cgcGrade }) };
            const review = normalizeSavedCondition(raw(filter), saved(answer, undefined, label));
            const { condition, summary } = review.conditionAssessment!;
            return JSON.stringify([condition, summary, review.photoAssessment?.condition, review.eligibleForComparison, supportedQuality(review, raw(filter)), rawOffer(review), matchesRawCondition(filter, review.conditionAssessment!)]);
        }));
        assert.equal(outcomes.size, 1, `${seen}, ${label}, ${filter}: ${[...outcomes].join("\n")}`);
    }
});

test("[critical:condition] the strong check keeps a copy's condition with any number, or none", async () => {
    for (const condition of ["near-mint", "lightly-played", "moderately-played"] as const) for (const numbers of NUMBERS) {
        const output = { photoCheck: { usable: true, problems: [], retakePhoto: null, advice: "" }, card: { name: null, number: null, set: null },
            conditionAssessment: { ...reading(condition), grade: numbers.grade, cgcGrade: numbers.cgcGrade ?? null } };
        const graded = await gradeListingPhotos(["front", "back"], { grade: async () => ({ output, reused: true, receipt: null }) });
        assert.deepEqual([graded.assessment?.condition, graded.read], [condition, output.conditionAssessment], JSON.stringify(numbers));
    }
});

test("[critical:condition] no copy is shown as better than its seller's box or its clear title", () => {
    for (const seen of ["mint", ...GROUPS] as const) for (const closeTo of [null, ...GROUPS]) for (const box of [null, ...GROUPS]) for (const ceiling of [null, ...GROUPS]) {
        const decided = decideCondition({ photos: seen, closeTo, box, ceiling })!, told = `${seen}/${closeTo}, box ${box}, limit ${ceiling}`;
        if (ceiling) assert.ok(!worseThan(ceiling, decided), told);
        // Only a neighbor the box names can make it better than the photos' own answer.
        if (worseThan(seen, decided)) assert.ok(decided === closeTo && decided === box && severity(seen) - severity(decided) === 1, told);
    }
    for (const seen of GROUPS) for (const [group, label] of Object.entries(BOX)) for (const inTitle of [true, false]) {
        const title = inTitle ? `Pikachu 58/102 ${{ "near-mint": "NM", "lightly-played": "LP", "moderately-played": "MP", "heavily-played": "HP" }[group]}` : "Pikachu 58/102";
        const shown = conditionOf(normalizeSavedCondition(raw(), saved(reading(seen), title, inTitle ? undefined : label)))!;
        assert.equal(shown, worseThan(group as AiCardCondition, seen) ? group : seen, `${seen}, seller ${group}, in the title ${inTitle}`);
    }
});

test("[critical:condition] the box settles a real tie in either order, and nothing else", () => {
    const decide = (photos: AiCardCondition, closeTo: AiCardCondition | null, label?: string, title = "Pikachu 58/102") => withinSellerCeiling({ ...reading(photos), closeTo }, title, label).condition;
    const nm = "near-mint", lp = "lightly-played", mp = "moderately-played";
    const cases: [AiCardCondition, AiCardCondition | null, string | undefined, AiCardCondition, string?][] = [
        [lp, mp, BOX[lp], lp], [mp, lp, BOX[lp], lp], [lp, mp, BOX[mp], mp], [mp, lp, BOX[mp], mp], [lp, nm, BOX[nm], nm], [nm, lp, BOX[lp], lp],
        // Outside the pair, the photos' own answer stands. Without a box there is nothing to settle it with.
        [mp, lp, BOX[nm], mp], [lp, mp, BOX[nm], lp], [lp, mp, undefined, lp], [mp, lp, undefined, mp],
        // Clearly worse photos win, and conditions that aren't neighbors are no tie.
        [mp, null, BOX[lp], mp], [mp, nm, BOX[nm], mp], ["mint", nm, BOX[nm], "mint"],
        // A title only limits. It never settles a tie for the better.
        [mp, lp, undefined, mp, "Pikachu 58/102 LP"], [nm, null, undefined, lp, "Pikachu 58/102 LP"], [nm, null, BOX[lp], mp, "Pikachu 58/102 MP"], [mp, lp, BOX[lp], mp, "Pikachu 58/102 MP"],
    ];
    for (const [photos, closeTo, label, expected, title] of cases) assert.equal(decide(photos, closeTo, label, title), expected, `${photos}/${closeTo}, ${label}, ${title}`);
});

test("[critical:condition] a confirmed crease settles a copy on the line, and other lines don't", () => {
    const creased = checked(reading("moderately-played", { closeTo: "lightly-played", findings: [...clean, finding("surface", "A crease reaches the bottom border.", "moderate", [1])] }));
    assert.deepEqual([creased.condition, creased.closeTo], ["damaged", undefined]);
    assert.equal(withinSellerCeiling(creased, "Pikachu 58/102", BOX["lightly-played"]).condition, "damaged");
    for (const detail of ["No crease is visible.", "The case is scratched.", "A possible crease may be a reflection."])
        assert.equal(observedCrease(finding("surface", detail, "minor", [1])), false, detail);
    assert.equal(checked(reading("lightly-played", { findings: [...clean, finding("surface", "The case is scratched; the card is clean.", "minor", [1])] })).condition, "lightly-played");
});

test("[critical:condition] the same wear in other words, another order or twice over is the same condition", () => {
    const wear = finding("edges", "Light whitening on several edges.", "minor"), holo = finding("surface", "One tiny holo scratch.", "minor", [1]);
    const ways: Finding[][] = [[wear], [finding("edges", "Whitening on several edges is light.", "minor")], [wear, wear], [finding("edges", "Light whitening on the left edge.", "minor", [1]), finding("edges", "Light whitening on the right edge.", "minor", [2])],
        [holo], [finding("surface", "The holo has one tiny scratch.", "minor", [1])]];
    for (const way of ways) for (const findings of [[...clean, ...way], [...way, ...clean], [...clean, ...way].reverse()])
        assert.equal(checked(reading("lightly-played", { findings })).condition, "lightly-played", way.map(row => row.detail).join(" "));
});

test("[critical:condition] a box changed from lightly to moderately played counts at once, keeps the AI's answer, and reopening changes nothing", () => {
    const answer = reading("near-mint", { summary: `${"Clean card. ".repeat(20)}Sharp edges`.slice(0, 249) + "." });
    const before = structuredClone(answer), first = normalizeSavedCondition(raw("lightly-played"), saved(answer, undefined, BOX["lightly-played"]));
    assert.deepEqual([conditionOf(first), first.eligibleForComparison, first.photoAssessment?.condition], ["lightly-played", true, "near-mint"]);
    assert.deepEqual(normalizeSavedCondition(raw("lightly-played"), first), first);
    const moved = { ...first, listingSnapshot: { ...first.listingSnapshot!, condition: BOX["moderately-played"] } };
    const second = normalizeSavedCondition(raw("lightly-played"), moved);
    assert.deepEqual([conditionOf(second), second.eligibleForComparison, second.photoAssessment?.condition], ["moderately-played", false, "near-mint"]);
    assert.doesNotMatch(second.conditionAssessment!.summary, /lightly played/, "only today's word is said");
    assert.deepEqual(normalizeSavedCondition(raw("lightly-played"), second), second);
    // The seller takes it back: the copy fits the search again.
    assert.deepEqual(normalizeSavedCondition(raw("lightly-played"), { ...second, listingSnapshot: first.listingSnapshot! }), first);
    assert.deepEqual(second.readAssessment, before, "the AI's own answer is never touched");
});

test("[critical:condition] a box first read on the listing itself brings a copy into a search for that condition", () => {
    // The search page says only "Ungraded", the photos say near mint, and the listing says lightly played.
    const summary = normalizeSavedCondition(raw("lightly-played"), saved(reading("near-mint"), undefined, "Ungraded"));
    assert.equal(summary.eligibleForComparison, false);
    const known = normalizeSavedCondition(raw("lightly-played"), { ...summary, listingSnapshot: { ...summary.listingSnapshot!, condition: BOX["lightly-played"] } });
    assert.deepEqual([conditionOf(known), known.eligibleForComparison, known.warnings], ["lightly-played", true, []]);
    const live = { title: "Pikachu 58/102 Base Set", conditionNotes: [], cardCondition: BOX["lightly-played"] } as unknown as ListingDetails, held = forListing(summary, live);
    assert.equal(conditionOf(held), "lightly-played");
    assert.equal(forListing(held, live), held, "reading it again changes nothing");
    // Opened again later, or compared on a search page that says only "Ungraded", it keeps the seller's word. So does a copy saved before that word was kept.
    const older = { ...held, readAssessment: undefined, listingSnapshot: summary.listingSnapshot! };
    for (const kept of [held, older]) {
        assert.equal(conditionOf(normalizeSavedCondition(raw(), kept)), "lightly-played");
        assert.equal(conditionOf(forListing(kept, { ...live, cardCondition: null })), "lightly-played");
    }
});

test("[critical:condition] a copy outside the searched condition stays out when its delivery cost arrives", () => {
    const waiting = saved(reading("near-mint"), undefined, undefined, { awaitingDelivery: true, eligibleForComparison: false }), terms = waiting.refreshedTerms!;
    const once = normalizeSavedCondition(raw("lightly-played"), waiting), twice = normalizeSavedCondition(raw("lightly-played"), once);
    assert.deepEqual(twice, once);
    assert.equal(withDelivery(twice, terms).eligibleForComparison, false);
    assert.equal(withDelivery(normalizeSavedCondition(raw("near-mint"), twice), terms).eligibleForComparison, true);
});

test("a copy shown from one side only is not called seen on the other", () => {
    const front = checked(reading("lightly-played", { coverage: { front: true, back: false, surface: true }, findings: clean.filter(row => row.area !== "back") }));
    assert.deepEqual([front.condition, front.coverage.back], ["lightly-played", false]);
});
