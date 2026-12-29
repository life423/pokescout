import assert from "node:assert/strict";
import test from "node:test";
import { checkCounts, differsFromName, photoCheckNote } from "../../client/src/components/find/search-workflow.ts";
import { CONDITION_OUTSIDE_SEARCH } from "../../shared/listing-review.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { judgePhotoCheck, type PhotoCheckReading } from "../../server/search/graded/photo-check.ts";

const assessed = { coverage: { front: true, back: true }, findings: [{ area: "back", severity: "none-visible", photoIndices: [2], detail: "Back visible." }, { area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." }] };
const review = (fields: Partial<ListingReview>) => ({ result: { analysisOutcome: "assessed", verdict: "likely-match", photos: [{ index: 1, url: "front.jpg" }, { index: 2, url: "back.jpg" }], ...fields } as ListingReview });

test("only supported progress gets a green check, even when a review produced a grade", () => {
    for (const entry of [
        review({ reviewStage: "identity", identityStatus: "unresolved" }),
        review({ conditionStatus: "insufficient-evidence" }),
        review({ reviewStage: "condition", eligibleForComparison: false, conditionStatus: "complete" }),
    ]) assert.equal(photoCheckNote(entry).verdict, "unchecked");
    assert.equal(photoCheckNote(review({ reviewStage: "identity", identityStatus: "confirmed" })).verdict, "pass");
    assert.equal(photoCheckNote(review({ reviewStage: "condition", conditionStatus: "complete", eligibleForComparison: true })).verdict, "unchecked");
});

test("a seller claim or hidden back never earns a condition slot; a separate assessed back does", () => {
    const back = assessed.findings[0]!;
    const hidden = { ...back, severity: "unassessable", detail: "Opaque holder." };
    const check = (...findings: unknown[]) => photoCheckNote(review({ reviewStage: "condition", conditionStatus: "complete",
        eligibleForComparison: true, summary: "Seller says the back is clean.",
        conditionAssessment: { condition: "near-mint", coverage: assessed.coverage, findings: [assessed.findings[1], ...findings] } as ListingReview["conditionAssessment"] }));
    assert.deepEqual(check(), { verdict: "unchecked", note: "Back not shown" });
    assert.deepEqual(check(hidden), { verdict: "unchecked", note: "Back not clear" });
    assert.equal(check({ ...back, area: "edges" }).condition, undefined);
    assert.equal(check({ ...hidden, photoIndices: [1] }, back).condition, "near-mint");
});

test("the right card in another condition is ruled out for that, never left open", () => {
    const worn = { reviewStage: "condition", identityStatus: "confirmed", conditionStatus: "complete", eligibleForComparison: false, warnings: [CONDITION_OUTSIDE_SEARCH] } as const;
    assert.deepEqual(photoCheckNote(review({ ...worn, warnings: [...worn.warnings] })), { verdict: "fail", note: "Different condition" });
    // Still open: which card it is, or what condition the photos show.
    assert.equal(photoCheckNote(review({ ...worn, warnings: [...worn.warnings], identityStatus: "unresolved" })).verdict, "unchecked");
    assert.equal(photoCheckNote(review({ ...worn, warnings: [] })).verdict, "unchecked");
});

test("the progress strip gives each checked listing a calm, plain reason", () => {
    assert.deepEqual(photoCheckNote({}), { verdict: "left" });
    assert.deepEqual(photoCheckNote({ error: "The title says this card isn't in English.", screened: true, otherCard: true }), { verdict: "fail", note: "Not in English" });
    assert.deepEqual(photoCheckNote({ error: "The title names card 9/130, a different card.", screened: true, otherCard: true }), { verdict: "fail", note: "Different card" });
    assert.deepEqual(photoCheckNote(review({ analysisOutcome: "no-usable-photos" })), { verdict: "left" });
    assert.deepEqual(photoCheckNote(review({})), { verdict: "pass", note: "Your card" });
    assert.equal(photoCheckNote(review({ conditionAssessment: { ...assessed, condition: "near-mint" } as ListingReview["conditionAssessment"] })).note, "AI condition: Near mint");
    assert.equal(photoCheckNote(review({ conditionAssessment: { ...assessed, condition: "near-mint" } as ListingReview["conditionAssessment"] })).condition, "near-mint");
    assert.deepEqual(photoCheckNote(review({ conditionAssessment: { ...assessed, condition: "lightly-played", findings: [...assessed.findings,
        { area: "corners", severity: "none-visible" }, { area: "corners", severity: "minor" }, { area: "front", severity: "major" }, { area: "edges", severity: "none-visible" }] } as unknown as ListingReview["conditionAssessment"] })).findings,
        { corners: "Minor wear", edges: "Clean" });
    assert.equal(photoCheckNote(review({ preflightExcluded: true })).note, "Doesn't fit your search");
    assert.equal(photoCheckNote(review({ identityTriage: "rejected", printingStatus: "conflicting", printingAssessment: { release: "celebrations", edition: null, confidence: "high", observations: [] } })).note, "Anniversary reprint");
    assert.equal(photoCheckNote(review({ identityTriage: "rejected", printingStatus: "conflicting" })).note, "Different printing");
    assert.equal(photoCheckNote(review({ identityTriage: "rejected" })).note, "Different card");
});

test("a copy that is still open says what comes next or what its photos leave out, never that the app is unsure", () => {
    const open = (fields: Partial<ListingReview>) => photoCheckNote(review(fields));
    assert.deepEqual(open({ reviewStage: "identity", identityStatus: "unresolved" }), { verdict: "unchecked", note: "Full check next" });
    const full = { reviewStage: "condition", conditionStatus: "insufficient-evidence", identityStatus: "unresolved", eligibleForComparison: false } as const;
    assert.equal(open({ ...full, unresolvedFields: ["edition"] }).note, "Printing marks hidden");
    assert.equal(open({ ...full, unresolvedFields: ["number"] }).note, "Card front hidden");
    assert.equal(open({ ...full, unresolvedFields: ["finish"] }).note, "Finish hidden");
    assert.equal(open({ ...full, identityStatus: "confirmed", unresolvedFields: [] }).note, "Wear hidden in photos");
    for (const fields of [{ ...full }, { ...full, identityStatus: "confirmed" as const }, { ...full, conditionStatus: "complete" as const }]) {
        assert.equal(open(fields).verdict, "unchecked", "an open copy is never ruled out");
        assert.doesNotMatch(open(fields).note, /unsure|confirm|verif|unclear/i);
    }
});

test("a finished check that only lacks a delivery cost is kept", () => {
    const result = photoCheckNote(review({ reviewStage: "condition", identityStatus: "confirmed", conditionStatus: "complete", eligibleForComparison: false, awaitingDelivery: true,
        conditionAssessment: { ...assessed, condition: "near-mint" } as ListingReview["conditionAssessment"] }));
    assert.deepEqual(result, { verdict: "pass", note: "AI condition: Near mint", condition: "near-mint", findings: {} });
});

test("full checks are counted among the copies that still match", () => {
    const copy = (fields: Partial<ListingReview>) => review({ identityTriage: "plausible", ...fields }).result;
    assert.deepEqual(checkCounts([copy({ reviewStage: "identity" }), copy({ reviewStage: "condition" }),
        copy({ reviewStage: "condition", identityTriage: "rejected" }), copy({ reviewStage: "condition", printingStatus: "conflicting" }),
        copy({ reviewStage: "condition", analysisOutcome: "invalid-response" })]), { matched: 2, assessed: 1 });
});

test("a slab set aside before its label read says why, never Skipped", () => {
    const criteria = parseCardSearch({ name: "Growlithe", number: "28/102", set: "Base Set", grader: "PSA", grade: "9", edition: "any", finish: "any" } as Parameters<typeof parseCardSearch>[0]);
    const seen: PhotoCheckReading = { holder: "slab", grader: "PSA", grade: "9", language: "english", anniversaryLogo: "absent", collectorNumber: "28/102" };
    const note = (change: Partial<PhotoCheckReading>) => {
        const { plausible, reason } = judgePhotoCheck({ ...seen, ...change }, criteria);
        assert.equal(plausible, false);
        const shown = photoCheckNote({ error: reason, screened: true, offerChecked: false });
        assert.equal(shown.verdict, "fail");
        return shown.note;
    };
    assert.equal(note({ grade: "MINT 7" }), "Grade 7");
    assert.equal(note({ grader: "CGC" }), "CGC slab");
    assert.equal(note({ holder: "raw" }), "Not graded");
    assert.equal(note({ holder: "not-a-card" }), "Not a single card");
    assert.equal(note({ language: "japanese" }), "Not in English");
    assert.equal(note({ anniversaryLogo: "present" }), "Anniversary reprint");
    assert.equal(note({ collectorNumber: "58/102" }), "Different card");
    const screened = (error: string) => photoCheckNote({ error, screened: true, offerChecked: false }).note;
    assert.equal(screened("The title names Topps, a different product."), "Different product");
    assert.equal(screened("The seller's feedback is below 95% positive."), "Seller under 95%");
    assert.equal(screened("This listing is no longer available."), "No longer for sale");
    assert.equal(screened("The seller doesn't quote shipping to your address."), "Can't ship to you");
    assert.equal(screened("The delivered price is outside your price range."), "Outside price range");
    assert.equal(screened("This offer can't be bought as listed."), "Doesn't fit your search");
    // A check that failed is still not a verdict on the copy.
    assert.equal(photoCheckNote({ error: "This listing could not be checked.", offerChecked: false }).verdict, "left");
});

test("extra words around the card's name are not another card", () => {
    for (const claim of ["Growlithe", "Pokemon Growlithe", "Growlithe 28/102", "1999 Pokémon Growlithe 1st Edition PSA 9"]) assert.equal(differsFromName(claim, "Growlithe"), false, claim);
    for (const [claim, name] of [["Arcanine", "Growlithe"], ["Fukano", "Growlithe"], ["Dark Raichu", "Raichu"], ["Raichu", "Dark Raichu"], ["Mewtwo EX", "Mewtwo"]] as const)
        assert.equal(differsFromName(claim, name), true, claim);
});

test("a slab ruled out by its full label check says so in a few words", () => {
    const note = (warning: string, fields: Partial<ListingReview> = {}) => photoCheckNote(review({ conditionStatus: "not-required", eligibleForComparison: false, warnings: [warning], ...fields })).note;
    const edition = (value: string) => ({ resolvedIdentity: [{ field: "edition", value, source: "photo", photoIndices: [1], evidence: "", sellerCorrections: [] }] }) as Partial<ListingReview>;
    assert.equal(note("The label shows PSA 8. You requested PSA 9."), "PSA 8");
    assert.equal(note("The photos show German text. This search compares English copies."), "Not in English");
    assert.equal(note("The photos show card 58/102. You requested 28/102."), "Different card");
    assert.equal(note("The visible edition does not match the selected Base Set printing.", edition("unlimited")), "Unlimited");
    assert.equal(note("The photographed label shows a different edition."), "Different printing");
    assert.equal(note("The holder appears damaged or opened."), "Damaged holder");
    assert.equal(note("The grading label is unclear in the seller photos.", { labelUnsure: "label" }), "Label hidden");
});
