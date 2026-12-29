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

test("the stronger AI's grade stands when the wear could be seen, and never lifts a copy whose holder hides it", async () => {
    assert.deepEqual(outcome(await ask(review(line), graded(seen(6)))), [6, "lightly-played", false, true]);
    assert.deepEqual(outcome(await ask(review(holder), graded(seen(9)))), [4, "moderately-played", true, true]);
    assert.deepEqual(outcome(await ask(review(holder), graded(seen(3)))), [3, "heavily-played", true, true], "it can still lower it");
});

test("a copy the stronger AI refuses counts as the best condition its photos prove", async () => {
    assert.deepEqual(outcome(await ask(review(seen(7)), refused("cropped"))), [4, "moderately-played", true, true]);
    assert.deepEqual(outcome(await ask(review(seen(4)), refused("cropped"))), [3, "heavily-played", true, true]);
    assert.deepEqual(outcome(await ask(review(holder), refused("in-thick-holder"))), [4, "moderately-played", true, true]);
    assert.deepEqual(outcome(await ask(review(line), refused("glare"))), [2, "damaged", true, true], "a line nobody could settle counts as a crease");
    assert.deepEqual(outcome(await ask(review(seen(7)), graded({ ...seen(8), confidence: "low" }))), [4, "moderately-played", true, true], "a grade it isn't sure of proves nothing more");
    assert.equal(await ask(review(seen(7)), refused("not-a-card")), null);
    assert.equal(await ask(review(seen(7)), refused("multiple-cards")), null);
    assert.equal(cautiousAssessment({ ...seen(6), coverage: { front: true, back: false, surface: true }, findings: seen(6).findings.filter(item => item.area !== "back") }).grade, 3, "a side nobody saw");
});

test("unusable sides cannot start strong grading or qualify through a saved cautious grade", async () => {
    for (const problem of ["blur", "stock", "duplicate", "same CDN photo", "missing front", "missing back"]) {
        const r = review(seen(7));
        const a = r.conditionAssessment!;
        if (problem === "blur") a.findings.find(f => f.area === "back")!.severity = "unassessable";
        if (problem === "stock") r.conditionConcerns = [{ kind: "stock-photo", photoIndices: [2], evidence: "Catalog back" }];
        if (problem === "duplicate") r.photos[1]!.url = r.photos[0]!.url;
        if (problem === "same CDN photo") {
            r.photos[0]!.url = "https://i.ebayimg.com/images/g/front/s-l225.jpg";
            r.photos[1]!.url = "https://i.ebayimg.com/images/g/front/s-l1600.webp?size=large";
        }
        if (problem === "missing front") a.findings = a.findings.filter(f => f.area !== "front");
        if (problem === "missing back") a.findings = a.findings.filter(f => f.area !== "back");
        assert.equal(recommendable({ ...r, cautiousGrade: true }), false, problem);
        assert.equal(await createStrongGrader({ read: async () => ({ criteria, review: r }), images: assert.fail,
            grade: assert.fail, save: assert.fail })(searchId, r.listingId, signal), null, problem);
    }
});

test("a front-only copy never qualifies, even with a cautious grade", async () => {
    const front = (assessment: ConditionAssessment): ConditionAssessment => ({ ...assessment, coverage: { front: true, back: false, surface: true },
        findings: assessment.findings.filter(item => item.area !== "back") });
    const one = (assessment: ConditionAssessment) => review(assessment, { photos: [{ index: 1, url: "photo1.jpg" }], reviewedPhotoCount: 1 });
    for (const first of [front(seen(null)), front(seen(7)), { ...front(seen(null)), findings: [] }])
        assert.equal(await createStrongGrader({ read: async () => ({ criteria, review: one(first) }), save: assert.fail,
            images: assert.fail, marks: assert.fail, grade: assert.fail })(searchId, one(first).listingId, signal), null);
    const creased = front(seen(null, { front: ["major", "A crease crosses the front."] }));
    assert.equal(await ask(one(creased), refused()), null);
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

test("a hidden copy is graded in the order of a played one", () => {
    const best = (assessment: ConditionAssessment) => prospect({ title: "Pikachu 58/102 Base Set", condition: "" }, 2000, criteria, review(assessment)).best;
    assert.deepEqual([holder, line, seen(null, { surface: ["major", "Heavy scratches and a line."] })].map(best), [1, 2, 1]);
});
