import assert from "node:assert/strict";
import test from "node:test";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { cautiousAssessment } from "../../server/search/cautious-grade.ts";
import { prospect } from "../../server/search/grade-need.ts";
import { recommendable } from "../../server/search/listing-condition.ts";
import { normalizeSavedCondition } from "../../server/search/review-context.ts";
import { confirmedCard, createStrongGrader } from "../../server/search/strong-grade.ts";
import { supportedReview, withDelivery } from "../../shared/deals.ts";
import type { ConditionAssessment, ListingReview } from "../../shared/listing-review.ts";
import { clearStampArea } from "./printing-fixture.ts";

const searchId = "a23e726a-0323-442a-bd36-e57d5bed6015", signal = new AbortController().signal;
const criteria = parseCardSearch({ name: "Pikachu", number: "58/102", set: "Base Set", grader: "raw", condition: "any" });
type Severity = ConditionAssessment["findings"][number]["severity"];
const seen = (grade: number | null, change: Partial<Record<"front" | "back" | "corners" | "edges" | "surface", [Severity, string]>> = {}): ConditionAssessment => ({
    condition: grade === null ? null : grade >= 7 ? "near-mint" : grade >= 6 ? "lightly-played" : grade >= 4 ? "moderately-played" : "heavily-played", grade, cgcGrade: grade, summary: "Seen.",
    confidence: grade === null ? "low" : "medium", coverage: { front: true, back: true, surface: true },
    findings: (["front", "back", "corners", "edges", "surface"] as const).map(area => {
        const [severity, detail] = change[area] ?? ["none-visible", "Clean."];
        return { area, severity, detail, photoIndices: [area === "back" ? 2 : 1] };
    }) });
/** Readings from the December 24 searches: a rigid holder over the corners and edges, and a line that may be a crease. */
const holder = seen(null, { corners: ["unassessable", "Corners are partly obscured by the rigid holder."], edges: ["unassessable", "Holder edges hide the card edges."] });
const line = seen(null, { back: ["moderate", "A thin line runs inward from the top edge; a crease cannot be ruled out."], corners: ["moderate", "Whitened corners."] });
const review = (assessment: ConditionAssessment, change: Partial<ListingReview> = {}): ListingReview => ({ listingId: "v1|110000000001|0", checkedAt: "2026-12-25T16:00:00.000Z", sourceFingerprint: "f",
    verdict: "likely-match", identityStatus: "confirmed", analysisOutcome: "assessed", mode: "deep", reviewStage: "condition", identityAnalysis: "full-photo-assessment",
    ...(assessment.grade === null ? { conditionStatus: "insufficient-evidence", reviewStatus: "insufficient-evidence", eligibleForComparison: false, gradeOpen: true }
        : { conditionStatus: "complete", reviewStatus: "complete", eligibleForComparison: true }),
    printingAssessment: clearStampArea(), printingStatus: "not-required", summary: "", observations: [], warnings: [], remainingQuestions: [], unresolvedFields: [], limitations: "",
    photos: [1, 2].map(index => ({ index, url: `photo${index}.jpg` })), reviewedPhotoCount: 2, conditionAssessment: assessment,
    refreshedTerms: { price: 20, shipping: 0, total: 20, shippingDestination: "60601", checkedAt: "2026-12-25T16:00:00.000Z", availability: "ACTIVE" }, ...change });
const refused = (...problems: string[]) => ({ status: "retake", assessment: null, retake: { problems, role: "front", advice: "" } });
const graded = (assessment: ConditionAssessment) => ({ status: "graded", assessment, card: { name: "Pikachu", number: "58/102", set: null } });
const ask = async (listed: ListingReview, answer: unknown, everyPhoto = false) => createStrongGrader({ read: async () => ({ criteria, review: listed }), save: async (_id, _criteria, value) => value,
    images: (async (urls: string[]) => urls.map(url => ({ url, dataUrl: url }))) as never, marks: async () => ({ number: "58/102", hp: null }), grade: (async () => answer) as never }, everyPhoto)(searchId, listed.listingId, signal);
const outcome = (result: ListingReview | null) => result && [result.conditionAssessment!.grade, result.conditionAssessment!.condition, Boolean(result.cautiousGrade), supportedReview(result, criteria, true) && recommendable(result)];

test("a right card the full check couldn't grade goes to the stronger AI, but is no pick without its answer", () => {
    for (const listed of [review(holder), review(line)]) {
        assert.equal(confirmedCard(listed, criteria), true);
        assert.equal(supportedReview(listed, criteria, true), false);
    }
    assert.equal(confirmedCard({ ...review(line), gradeOpen: undefined }, criteria), false);
    assert.equal(confirmedCard({ ...review(line), verdict: "unclear" }, criteria), false, "the card itself must be settled");
    const waiting = review(line, { awaitingDelivery: true });
    assert.equal(confirmedCard(waiting, criteria), false, "delivery comes first");
    assert.equal(confirmedCard(withDelivery(waiting, waiting.refreshedTerms!), criteria), true);
});

test("the stronger AI's grade stands when the wear could be seen, and a holder that hides it lowers the order, not the condition", async () => {
    assert.deepEqual(outcome(await ask(review(line), graded(seen(6)))), [6, "lightly-played", false, true]);
    assert.deepEqual(outcome(await ask(review(holder), graded(seen(9)))), [4, "near-mint", true, true], "no wear was seen, so none is counted. Only its place in the order is lower");
    assert.deepEqual(outcome(await ask(review(holder), graded(seen(3)))), [3, "heavily-played", true, true], "it can still lower it");
});

test("a copy the stronger AI refuses keeps the condition its photos show", async () => {
    assert.deepEqual(outcome(await ask(review(seen(7)), refused("cropped"))), [4, "near-mint", true, true], "its corners are cut off");
    for (const [first, grade, condition] of [[9, 8, "near-mint"], [7, 6, "near-mint"], [5, 4, "moderately-played"], [4, 3, "moderately-played"]] as const)
        assert.deepEqual(outcome(await ask(review(seen(first)), refused("glare"))), [grade, condition, true, true], "the order's number is what a first grade usually turns out to be");
    assert.deepEqual(outcome(await ask(review({ ...seen(7), findings: seen(7).findings.filter(item => item.area !== "corners") }), refused("glare"))), [4, "near-mint", true, true], "corners nobody saw");
    assert.deepEqual(outcome(await ask(review(holder), refused("in-thick-holder"))), [4, "near-mint", true, true]);
    assert.deepEqual(outcome(await ask(review(line), refused("glare"))), [2, "damaged", true, true], "a line nobody could settle counts as a crease");
    assert.deepEqual(outcome(await ask(review(seen(7)), graded({ ...seen(8), confidence: "low" }))), [6, "near-mint", true, true], "a grade it isn't sure of proves nothing more");
    assert.equal(await ask(review(seen(7)), refused("not-a-card")), null);
    assert.equal(await ask(review(seen(7)), refused("multiple-cards")), null);
    const front = cautiousAssessment({ ...seen(6), coverage: { front: true, back: false, surface: true }, findings: seen(6).findings.filter(item => item.area !== "back") });
    assert.deepEqual([front.condition, front.grade, front.coverage], ["lightly-played", 3, { front: true, back: false, surface: true }], "a side nobody saw is never called seen");
});

test("an auction with one photo keeps the condition its front shows, and costs no strong grade", async () => {
    const front = (assessment: ConditionAssessment): ConditionAssessment => ({ ...assessment, coverage: { front: true, back: false, surface: true },
        findings: assessment.findings.filter(item => item.area !== "back") });
    const one = (assessment: ConditionAssessment) => review(assessment, { photos: [{ index: 1, url: "photo1.jpg" }], reviewedPhotoCount: 1 });
    for (const [first, condition] of [[front(seen(null)), "near-mint"], [front(seen(7)), "near-mint"], [front(seen(4)), "moderately-played"], [{ ...front(seen(null)), findings: [] }, "moderately-played"]] as const)
        assert.deepEqual(outcome(await createStrongGrader({ read: async () => ({ criteria, review: one(first) }), save: async (_id, _criteria, value) => value,
            marks: async () => ({ number: "58/102", hp: null }), grade: assert.fail })(searchId, one(first).listingId, signal)), [3, condition, true, true]);
    const creased = front(seen(null, { front: ["major", "A crease crosses the front."] }));
    assert.equal((await ask(one(creased), refused()))!.conditionAssessment!.condition, "damaged");
    assert.equal(await createStrongGrader({ read: async () => ({ criteria, review: review(seen(7)) }), images: async () => [], save: assert.fail, number: assert.fail, grade: assert.fail })(searchId, "x", signal), null,
        "two photos that didn't load say nothing yet");
});

test("the cautious condition survives being saved, and the seller's words can still lower it", async () => {
    const result = (await ask(review(holder), refused("in-thick-holder")))!;
    assert.equal(normalizeSavedCondition(criteria, result).conditionAssessment!.grade, 4);
    const listed = { ...result, listingSnapshot: { title: "Pikachu 58/102 Damaged", condition: null } as unknown as ListingReview["listingSnapshot"] };
    assert.equal(normalizeSavedCondition(criteria, listed).conditionAssessment!.condition, "damaged");
    assert.equal(await ask(result, assert.fail, true), result, "looking at every photo again buys nothing");
});

test("neither wear hidden by a holder nor a line nobody could name limits what a copy may be", () => {
    const best = (assessment: ConditionAssessment) => prospect({ title: "Pikachu 58/102 Base Set", condition: "" }, 2000, criteria, review(assessment)).best;
    assert.deepEqual([holder, line, seen(null, { surface: ["major", "Heavy scratches and a line."] })].map(best), [3, 3, 3]);
});
