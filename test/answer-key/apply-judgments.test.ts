// Synthetic fixtures only: no real listing IDs, prices or photos.
import assert from "node:assert/strict";
import test from "node:test";
import { applyJudgment, rankByRule, toCollectorJudgment } from "../../scripts/answer-key/apply-judgments.ts";
import type { CardLabel } from "../../scripts/answer-key/labels.ts";

const coverage = { front: true, back: true, corners: true, edges: true, holo: true, closeups: false };
const packet = { copies: [
    { letter: "A", listingId: "v1|100000001|0", delivered: 20, photoCount: 4 },
    { letter: "B", listingId: "v1|100000002|0", delivered: 30, photoCount: 2 },
    { letter: "C", listingId: "v1|100000003|0", delivered: 12, photoCount: 1 },
] };
const copy = (letter: string, band: "NM" | "LP" | "MP" | "HP" | "DMG" | null, extra: Record<string, unknown> = {}) => ({
    letter, exactCard: "yes" as const, band, bandConfidence: "medium" as const, defects: [], coverage, sellerClaim: null, vsSeller: "unstated" as const,
    neverRecommend: false, note: "", ...extra,
});
const raw = {
    slug: "00-test", best: "B", top5: ["B", "A"], acceptable: ["B", "A"], confidence: "medium" as const, reason: "cleanest copy",
    premiumJustified: { answer: "yes" as const, why: "NM for a modest premium" },
    copies: [copy("A", "LP", { sellerClaim: "NM", vsSeller: "overgraded" }), copy("B", "NM"), copy("C", "DMG", { neverRecommend: true, neverReason: "crease" })],
};
const label: CardLabel = {
    audit: 0, name: "Test", best: "v1|100000001|0", ties: [], prohibited: [], band: "lightly-played", confidence: "needs-Andrew", reason: "audit",
    candidates: [], source: "audit",
};

test("letters become listing IDs and seller claims become over/undergraded lists", () => {
    const judgment = toCollectorJudgment(raw, packet, "2026-12-21T00:00:00.000Z");
    assert.equal(judgment.source, "ai-provisional");
    assert.equal(judgment.best, "v1|100000002|0");
    assert.deepEqual(judgment.top5, ["v1|100000002|0", "v1|100000001|0"]);
    assert.deepEqual(judgment.overgraded, ["v1|100000001|0"]);
    assert.deepEqual(judgment.neverRecommend, [{ id: "v1|100000003|0", reason: "crease" }]);
});

test("malformed judgments are refused", () => {
    assert.throws(() => toCollectorJudgment({ ...raw, copies: raw.copies.slice(0, 2) }, packet, ""), /not judged: C/);
    assert.throws(() => toCollectorJudgment({ ...raw, best: "C", top5: ["C"] }, packet, ""), /never-recommend/);
    assert.throws(() => toCollectorJudgment({ ...raw, top5: ["A", "B"] }, packet, ""), /start with the best/);
    assert.throws(() => toCollectorJudgment({ ...raw, acceptable: ["Z"] }, packet, ""), /unknown copy letter Z/);
});

test("an ai-provisional label replaces the audit pick but never claims to be sure", () => {
    const updated = applyJudgment(label, toCollectorJudgment(raw, packet, ""));
    assert.equal(updated.source, "ai-provisional");
    assert.equal(updated.confidence, "needs-Andrew");
    assert.equal(updated.best, "v1|100000002|0");
    assert.equal(updated.auditBest, "v1|100000001|0");
    assert.deepEqual(updated.ties, ["v1|100000001|0"]);
    assert.equal(updated.band, "near-mint");
    assert.ok(updated.prohibited.some(row => row.id === "v1|100000003|0"));
});

test("the winner rule ranks only the copies the judgment accepted, beside the photo pick", () => {
    const judgment = toCollectorJudgment(raw, packet, "");
    // A is LP at $20, B is NM at $30: 50% more is inside vintage's 65%, but not modern's 15% or the flat 25%.
    assert.deepEqual(rankByRule(judgment, "vintage"), { era: "vintage", winner: "v1|100000002|0", top5: ["v1|100000002|0", "v1|100000001|0"],
        flat25Winner: "v1|100000001|0", firstRoundGradeOnly: false });
    assert.equal(rankByRule(judgment, "modern").winner, "v1|100000001|0");
    assert.equal(rankByRule({ ...judgment, top5: [judgment.best!], acceptable: [] }, "modern").winner, "v1|100000002|0", "copies it did not accept never win");
});

test("Andrew's confirmed label keeps its picks; the judgment is attached beside it", () => {
    const confirmed: CardLabel = { ...label, source: "Andrew", confidence: "sure" };
    const updated = applyJudgment(confirmed, toCollectorJudgment(raw, packet, ""));
    assert.equal(updated.best, label.best);
    assert.equal(updated.source, "Andrew");
    assert.equal(updated.collector?.best, "v1|100000002|0");
});
