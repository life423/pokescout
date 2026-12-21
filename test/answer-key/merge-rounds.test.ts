// Synthetic fixtures only.
import assert from "node:assert/strict";
import test from "node:test";
import type { CollectorJudgment, CopyJudgment, JudgmentConfidence, ShortBand } from "../../scripts/answer-key/labels.ts";
import { mergeRounds } from "../../scripts/answer-key/merge-rounds.ts";
import { openChallengers, sampleChallengers } from "../../scripts/answer-key/shortlist.ts";
import type { SnapshotListing } from "../../scripts/answer-key/snapshot.ts";

const copy = (id: string, band: ShortBand, extra: Partial<CopyJudgment> = {}): CopyJudgment => ({
    id, band, exactCard: "yes", bandConfidence: "medium", defects: [], coverage: { front: true, back: true, corners: true, edges: true, holo: true, closeups: false },
    photos: 2, sellerClaim: null, vsSeller: "unstated", delivered: 10, neverRecommend: false, note: "", ...extra,
});
const judgment = (top5: string[], copies: CopyJudgment[], confidence: JudgmentConfidence = "high"): CollectorJudgment => ({
    source: "ai-provisional", inspectedAt: "", best: top5[0] ?? null, top5, acceptable: top5, overgraded: [], undergraded: [],
    neverRecommend: copies.filter(row => row.neverRecommend).map(row => ({ id: row.id, reason: row.note })),
    premiumJustified: { answer: "no", why: "" }, confidence, reason: "", copies,
});
const first = judgment(["a", "b", "c", "d"], [copy("a", "NM"), copy("b", "LP"), copy("c", "LP"), copy("d", "MP")]);

test("the same winner twice is high only when nothing cheaper is left unseen", () => {
    const second = judgment(["a", "x", "b", "c"], [copy("a", "NM"), copy("b", "LP"), copy("c", "LP"), copy("x", "LP")]);
    assert.equal(mergeRounds(first, second, 1).judgment.confidence, "high");
    const merged = mergeRounds(first, second, 30);
    assert.equal(merged.judgment.confidence, "medium");
    assert.equal(merged.rounds.outcome, "same");
    assert.equal(merged.rounds.stillUninspected, 29);
    assert.deepEqual(merged.judgment.top5, ["a", "x", "b", "c", "d"]);
    const lettered = mergeRounds({ ...first, copies: first.copies.map(row => ({ ...row, letter: "A" })) }, { ...second, copies: second.copies.map(row => ({ ...row, letter: "B" })) }, 1);
    assert.deepEqual([...new Set(lettered.judgment.copies.map(row => row.letter))], ["B", undefined], "only the round the reason was written from keeps its letters");
});

test("an uninspected copy can take first place, at medium confidence", () => {
    const merged = mergeRounds(first, judgment(["x", "y", "a"], [copy("a", "LP"), copy("b", "LP"), copy("c", "LP"), copy("x", "NM"), copy("y", "NM")]), 2);
    assert.equal(merged.judgment.best, "x");
    assert.equal(merged.rounds.outcome, "challenger");
    assert.equal(merged.rounds.challengersAboveFirst, 2);
    assert.equal(merged.judgment.confidence, "medium");
    assert.deepEqual(merged.rounds.bands[0], { id: "a", first: "NM", second: "LP" });
    assert.equal(merged.judgment.copies.find(row => row.id === "a")?.band, "LP", "the stricter second reading is kept");
});

test("two inspectors ordering the same copies differently is low confidence", () => {
    const merged = mergeRounds(first, judgment(["b", "a"], [copy("a", "LP"), copy("b", "LP"), copy("c", "MP")]), 0);
    assert.equal(merged.rounds.outcome, "reordered");
    assert.equal(merged.judgment.confidence, "low");
});

test("a copy either round rules out never comes back", () => {
    const crease = copy("a", "DMG", { neverRecommend: true, note: "crease" });
    const merged = mergeRounds(first, judgment([], [crease, copy("b", "HP"), copy("c", "HP")]), 0).judgment;
    assert.equal(merged.best, "d");
    assert.ok(!merged.acceptable.includes("a"));
    assert.deepEqual(merged.neverRecommend, [{ id: "a", reason: "crease" }]);
});

test("challengers are unseen, priced copies of the exact print that cost no more", () => {
    const listing = (id: string, title: string, delivered: number | null, extra: object = {}) => ({ id, title, delivered, cardCondition: null, photos: [{ url: "", sha256: null, localPath: null }], ...extra }) as SnapshotListing;
    const card = { name: "Testmon", number: "7/64" };
    const rows = [listing("seen", "Testmon 7/64 Holo", 9), listing("ok", "Testmon 7/64 Holo LP", 10.5), listing("over", "Testmon 7/64 Holo", 10.51), listing("unquoted", "Testmon 7/64 Holo", null),
        listing("hp", "Testmon 7/64 Holo Heavily Played", 5), listing("other", "Testmon 23/64", 5), listing("promo", "Testmon 7/64 Prerelease", 5), listing("japan", "Testmon 7/64 Japanese", 5), listing("bare", "Testmon 7/64 Holo", 5, { photos: [] })];
    assert.deepEqual(openChallengers(rows, card, new Set(["seen"]), 10).map(row => row.id), ["ok"]);
});

test("the sample is repeatable and does not depend on input order", () => {
    const rows = Array.from({ length: 20 }, (_, index) => ({ id: `id${index}` }));
    const picked = sampleChallengers(rows, 5, "seed");
    assert.equal(picked.length, 5);
    assert.deepEqual(sampleChallengers([...rows].reverse(), 5, "seed"), picked);
    assert.notDeepEqual(sampleChallengers(rows, 5, "other seed"), picked);
});
