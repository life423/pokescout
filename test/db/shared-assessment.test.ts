import assert from "node:assert/strict";
import test from "node:test";
import { assessmentKey, sharedAssessment, assessmentRow } from "../../server/db/shared-assessment.ts";

const question = { prompt: JSON.stringify({ listingId: "v1|123456789012|0", sourceFingerprint: "same", listingTitle: "Private title", itemSpecifics: { Set: "Fossil" } }),
    schemaName: "listing_full_assessment_v2", instructions: "grade", schema: { version: 2 } };
const details = { id: "v1|123456789012|0", title: "Private title", seller: { username: "PrivateSeller" } };
const photos = ["a".repeat(64), "b".repeat(64)];
const key = assessmentKey(question, photos, "model");
const answer = { identityReading: { observations: [{ field: "name", source: "photo", value: "Pichu" }] },
    identityConcerns: [], conditionAssessment: { grade: 5, cgcGrade: 5.5, findings: [{ detail: "Pale lines across artwork" }] } };

test("Pichu reuses one immutable photo reading across searches only for identical ordered evidence and grader", async () => {
    const saved = assessmentRow(key, details, answer)!;
    assert.doesNotMatch(JSON.stringify(saved), /Private title|PrivateSeller/);
    const request = async (k: string) => sharedAssessment(k, details, async ids => ids.includes(key) ? new Map([[key, saved.data]]) : new Map());
    assert.deepEqual(await request(key), answer);
    for (const changed of [assessmentKey(question, [...photos].reverse(), "model"), assessmentKey(question, photos, "other"),
        assessmentKey({ ...question, prompt: question.prompt.replace("Fossil", "Base") }, photos, "model"),
        assessmentKey({ ...question, instructions: "different" }, photos, "model")]) assert.equal(await request(changed), undefined);
});

test("storage failure or an absent seller never supplies a shared assessment", async () => {
    assert.equal(await sharedAssessment(key, details, async () => { throw new Error("offline"); }), undefined);
    assert.equal(assessmentRow(key, { ...details, seller: null }, answer), undefined);
    assert.equal(assessmentRow(key, details, { ...answer, title: details.title }), undefined);
    assert.equal(assessmentRow(key, details, { ...answer, conditionAssessment: { summary: details.seller.username } }), undefined);
});
