// Synthetic fixtures only: no real listing IDs, prices or photos.
import assert from "node:assert/strict";
import test from "node:test";
import { toTiebreak } from "../../scripts/answer-key/apply-judgments.ts";
import type { CollectorJudgment, CopyJudgment, JudgmentConfidence, ShortBand } from "../../scripts/answer-key/labels.ts";
import type { RoundComparison } from "../../scripts/answer-key/merge-rounds.ts";
import { disputedCopies, needsSettling, settle, type Tiebreak } from "../../scripts/answer-key/settle.ts";

const copy = (id: string, band: ShortBand | null, extra: Partial<CopyJudgment> = {}): CopyJudgment => ({
    id, letter: id.toUpperCase(), exactCard: "yes", band, bandConfidence: "medium", defects: [], photos: 2, sellerClaim: null, vsSeller: "unstated", delivered: 10, neverRecommend: false, note: "",
    coverage: { front: true, back: true, corners: true, edges: true, holo: true, closeups: false }, ...extra,
});
const rounds = (extra: Partial<RoundComparison> = {}): RoundComparison => ({ firstBest: "a", secondBest: "a", outcome: "same", bands: [], challengersInspected: 8, challengersAboveFirst: 0, stillUninspected: 0, ...extra });
const judge = (top5: string[], copies: CopyJudgment[], confidence: JudgmentConfidence = "medium", extra: Partial<CollectorJudgment> = {}): CollectorJudgment => ({
    source: "ai-provisional", inspectedAt: "", best: top5[0] ?? null, top5, acceptable: top5, overgraded: [], undergraded: [],
    neverRecommend: copies.filter(row => row.neverRecommend).map(row => ({ id: row.id, reason: "crease" })), premiumJustified: { answer: "no", why: "" }, confidence, reason: "read", copies, ...extra,
});
const ruling = (winner: string | null, copies: Tiebreak["copies"]): Tiebreak => ({ winner, copies, observation: "chip on the front edge" });
const ruled = (id: string, band: ShortBand, neverRecommend = false) => ({ id, band, neverRecommend, observation: `${id} seen` });

test("open cards are the low-confidence ones and those whose rounds disagreed about a winner", () => {
    const copies = [copy("a", "LP"), copy("b", "LP")];
    assert.equal(needsSettling(judge(["a"], copies, "medium", { rounds: rounds() })), false);
    assert.equal(needsSettling(judge(["a"], copies, "low", { rounds: rounds() })), true);
    assert.equal(needsSettling(judge(["b"], copies, "medium", { rounds: rounds({ outcome: "challenger" }) })), true);
    assert.equal(needsSettling(judge(["a"], copies, "medium", { rounds: rounds({ bands: [{ id: "a", first: "NM", second: "LP" }] }) })), true);
    assert.equal(needsSettling(judge(["a"], copies, "medium", { rounds: rounds({ bands: [{ id: "b", first: "NM", second: "LP" }] }) })), false, "a grade that moved lower down");
});

test("a tiebreak is needed for another winner or another grade on a contender, not for the rest", () => {
    const before = judge(["a", "b"], [copy("a", "LP"), copy("b", "LP"), copy("c", "MP")]);
    assert.deepEqual(disputedCopies(before, judge(["a", "b"], [copy("a", "LP"), copy("b", "MP"), copy("c", "HP")])), []);
    assert.deepEqual(disputedCopies(before, judge(["b", "a"], [copy("a", "LP"), copy("b", "LP"), copy("c", "MP")])), ["a", "b"]);
    assert.deepEqual(disputedCopies(before, judge(["a", "c"], [copy("a", "MP"), copy("b", "LP"), copy("c", "MP")])), ["a", "c"], "compared with the runner-up");
    assert.throws(() => settle(before, judge(["b"], [copy("a", "LP"), copy("b", "LP")]), null), /no tiebreak/);
});

test("reads that converge raise confidence, but high needs every cheaper copy inspected", () => {
    const third = judge(["a", "b"], [copy("a", "LP"), copy("b", "LP")]);
    const from = (open: number) => settle(judge(["a", "b"], [copy("a", "LP"), copy("b", "LP")], "low", { rounds: rounds({ stillUninspected: open }) }), third, null);
    assert.equal(from(0).confidence, "high");
    assert.equal(from(12).confidence, "medium");
    assert.equal(from(0).settled!.aiReads, 3);
    assert.equal(from(0).source, "ai-provisional", "never human-confirmed");
    const reordered = settle(judge(["a", "b"], [copy("a", "LP"), copy("b", "LP")], "low", { rounds: rounds({ firstBest: "b", outcome: "reordered" }) }), third, null);
    assert.equal(reordered.confidence, "medium", "two of three reads");
});

test("the tiebreak decides the winner and the disputed grades", () => {
    const before = judge(["a", "b"], [copy("a", "NM", { sellerClaim: "NM", vsSeller: "accurate" }), copy("b", "LP"), copy("d", "HP")], "low", { rounds: rounds() });
    const third = judge(["b", "a"], [copy("a", "MP"), copy("b", "LP")]);
    const settled = settle(before, third, ruling("b", [ruled("a", "LP"), ruled("b", "LP")]));
    assert.equal(settled.best, "b");
    assert.equal(settled.confidence, "medium");
    assert.equal(settled.settled!.winnerChanged, true);
    assert.equal(settled.settled!.aiReads, 4);
    assert.deepEqual(settled.settled!.bands, [{ id: "a", before: "NM", after: "LP" }]);
    assert.deepEqual(settled.overgraded, ["a"], "the seller's claim is compared with the settled grade");
    assert.equal(settled.copies.find(row => row.id === "d")?.letter, undefined, "letters belong to the newest packet");
});

test("a crease found late rules a copy out, and a tiebreak can clear one", () => {
    const before = judge(["a", "b"], [copy("a", "LP"), copy("b", "LP")], "medium", { rounds: rounds() });
    const third = judge(["b"], [copy("a", "DMG", { neverRecommend: true }), copy("b", "LP")]);
    const out = settle(before, third, ruling("b", [ruled("a", "DMG", true), ruled("b", "LP")]));
    assert.equal(out.best, "b");
    assert.ok(!out.top5.includes("a") && !out.acceptable.includes("a") && out.neverRecommend.some(row => row.id === "a"));
    const cleared = settle(before, third, ruling("a", [ruled("a", "LP"), ruled("b", "LP")]));
    assert.equal(cleared.best, "a");
    assert.deepEqual(cleared.neverRecommend, []);
});

test("photos that cannot separate the copies keep the card low, with the reason", () => {
    const before = judge(["a", "b"], [copy("a", "LP"), copy("b", "LP")], "low", { rounds: rounds({ firstBest: "b" }) });
    const third = judge(["b", "a"], [copy("a", "LP"), copy("b", "LP")]);
    const open = settle(before, third, ruling(null, [ruled("a", "LP"), ruled("b", "LP")]));
    assert.equal(open.best, "b", "the copy more reads chose");
    assert.equal(open.confidence, "low");
    assert.match(open.settled!.openReason!, /cannot separate/);
});

test("a copy only the third read ruled out needs a second look, which can clear it", () => {
    const before = judge(["a", "b"], [copy("a", "LP"), copy("b", "MP")], "medium", { rounds: rounds() });
    const third = judge(["a"], [copy("a", "LP"), copy("b", "DMG", { neverRecommend: true })]);
    assert.throws(() => settle(before, third, null), /nobody checked/);
    assert.deepEqual(settle(before, third, null, [ruled("b", "DMG", true)]).neverRecommend.map(row => row.id), ["b"]);
    const cleared = settle(before, third, null, [ruled("b", "HP")]);
    assert.deepEqual(cleared.neverRecommend, []);
    assert.equal(cleared.copies.find(row => row.id === "b")?.band, "HP");
    assert.equal(cleared.settled!.aiReads, 3, "a second look at another copy is not another read of the card");
});

test("malformed tiebreaks are refused", () => {
    const packet = { copies: [{ letter: "P", listingId: "a" }, { letter: "Q", listingId: "b" }] };
    const row = (letter: string, neverRecommend = false) => ({ letter, band: "LP" as const, neverRecommend, observation: "" });
    assert.equal(toTiebreak({ winner: "Q", copies: [row("P"), row("Q")], observation: "x" }, packet).winner, "b");
    assert.throws(() => toTiebreak({ winner: "P", copies: [row("P")], observation: "x" }, packet), /judged once/);
    assert.throws(() => toTiebreak({ winner: "Z", copies: [row("P"), row("Q")], observation: "x" }, packet), /unknown winner/);
    assert.throws(() => toTiebreak({ winner: "P", copies: [row("P", true), row("Q")], observation: "x" }, packet), /never-recommend/);
    assert.throws(() => toTiebreak({ winner: null, copies: [row("P"), row("Q")], observation: " " }, packet), /deciding observation/);
});
