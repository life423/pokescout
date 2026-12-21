// Synthetic fixtures only: no real listing IDs, prices or photos.
import assert from "node:assert/strict";
import test from "node:test";
import { AUDIT_CARDS } from "../../scripts/answer-key/config.ts";
import { chooseWinner, eraOf, PREMIUM_PRESETS, rankCopies, scheduledLimitCents, upgradeLimitCents, type RuleCandidate } from "../../scripts/answer-key/winner-rule.ts";

const copy = (id: string, band: RuleCandidate["band"], delivered: number | null, prohibited = false): RuleCandidate => ({ id, band, delivered, prohibited });

test("the cheapest copy wins within one condition band", () => {
    const result = chooseWinner([copy("b", "lightly-played", 12), copy("a", "lightly-played", 10), copy("c", "lightly-played", 15)]);
    assert.equal(result.winnerId, "a");
    assert.equal(result.baselineId, "a");
    assert.deepEqual(result.qualifyingUpgrades, []);
});

test("a cleaner copy wins when its premium is within N% per condition step", () => {
    const within = chooseWinner([copy("mp", "moderately-played", 10), copy("lp", "lightly-played", 12.5)], { premiumPercent: 25 });
    assert.equal(within.winnerId, "lp", "exactly 25% more for one step qualifies");
    const beyond = chooseWinner([copy("mp", "moderately-played", 10), copy("lp", "lightly-played", 12.51)], { premiumPercent: 25 });
    assert.equal(beyond.winnerId, "mp", "one cent over the limit does not");
});

test("each condition step adds another N% allowance", () => {
    assert.equal(chooseWinner([copy("hp", "heavily-played", 10), copy("lp", "lightly-played", 15)], { premiumPercent: 25 }).winnerId, "lp");
    assert.equal(chooseWinner([copy("hp", "heavily-played", 10), copy("lp", "lightly-played", 15.01)], { premiumPercent: 25 }).winnerId, "hp");
    assert.equal(upgradeLimitCents(10, 2, 25), 1500);
    assert.equal(upgradeLimitCents(19.99, 1, 25), 2498, "limits round down to whole cents");
});

test("upgrades are measured from the cheapest copy and never chained", () => {
    // NM is within 25% of LP, but two steps above MP it needs <= $15.00.
    const result = chooseWinner([copy("mp", "moderately-played", 10), copy("lp", "lightly-played", 12.5), copy("nm", "near-mint", 15.6)], { premiumPercent: 25 });
    assert.equal(result.winnerId, "lp");
    assert.deepEqual(result.qualifyingUpgrades, ["lp"]);
});

test("the highest qualifying band wins, then the lower total", () => {
    const result = chooseWinner([copy("mp", "moderately-played", 20), copy("lp-high", "lightly-played", 24.5),
        copy("lp-low", "lightly-played", 22), copy("nm", "near-mint", 29.9)]);
    assert.equal(result.winnerId, "nm");
    assert.deepEqual(result.qualifyingUpgrades.sort(), ["lp-high", "lp-low", "nm"]);
});

test("unknown condition, unquoted shipping, vetoes and damaged copies never win", () => {
    const result = chooseWinner([copy("unknown", null, 1), copy("unquoted", "near-mint", null), copy("creased", "near-mint", 2, true),
        copy("damaged", "damaged", 3), copy("ok", "heavily-played", 30)]);
    assert.equal(result.winnerId, "ok");
    assert.deepEqual(result.excluded.map(row => [row.id, row.reason]), [["unknown", "unknown condition"], ["unquoted", "unquoted delivered price"],
        ["creased", "prohibited"], ["damaged", "below minimum band"]]);
    assert.equal(chooseWinner([copy("damaged", "damaged", 3)], { minimumBand: "damaged" }).winnerId, "damaged");
});

test("same-band copies within the tie tolerance are acceptable ties", () => {
    const result = chooseWinner([copy("a", "lightly-played", 10), copy("b", "lightly-played", 10.4), copy("c", "lightly-played", 10.6),
        copy("d", "moderately-played", 10.1)]);
    assert.equal(result.winnerId, "a");
    assert.deepEqual(result.ties, ["b"], "within 50 cents, same band only");
    assert.deepEqual(chooseWinner([copy("a", "lightly-played", 100), copy("b", "lightly-played", 101.9)]).ties, ["b"], "2% of a larger total");
    assert.deepEqual(chooseWinner([copy("a", "lightly-played", 10), copy("b", "lightly-played", 10.4)], { tieCents: 0, tiePercent: 0 }).ties, []);
});

test("an upgrade tie must also meet the premium limit", () => {
    const result = chooseWinner([copy("mp", "moderately-played", 10), copy("lp", "lightly-played", 12.3), copy("lp-over", "lightly-played", 12.6)], { premiumPercent: 25 });
    assert.equal(result.winnerId, "lp");
    assert.deepEqual(result.ties, []);
});

test("results do not depend on input order", () => {
    const rows = [copy("z", "lightly-played", 10), copy("y", "lightly-played", 10), copy("x", "near-mint", 10)];
    const forward = chooseWinner(rows), backward = chooseWinner([...rows].reverse());
    assert.deepEqual(forward, backward);
    assert.equal(forward.winnerId, "x", "at an equal total the cleaner copy is the baseline");
    assert.deepEqual(chooseWinner([copy("z", "lightly-played", 10), copy("y", "lightly-played", 10)]).winnerId, "y", "then the listing ID");
});

test("the premium setting is configurable, including zero", () => {
    const rows = [copy("mp", "moderately-played", 10), copy("lp", "lightly-played", 11)];
    assert.equal(chooseWinner(rows, { premiumPercent: 0 }).winnerId, "mp");
    assert.equal(chooseWinner(rows, { premiumPercent: 10 }).winnerId, "lp");
    assert.equal(chooseWinner(rows, { premiumPercent: 10 }).premiumPercent, 10);
    assert.equal(chooseWinner(rows).premiumPercent, null, "an era table decided");
});

test("each era has its own default premiums", () => {
    const lpNm = (nm: number) => [copy("lp", "lightly-played", 10), copy("nm", "near-mint", nm)];
    assert.equal(chooseWinner(lpNm(16.5)).winnerId, "nm", "vintage by default: NM may cost 65% more");
    assert.equal(chooseWinner(lpNm(16.51)).winnerId, "lp");
    assert.equal(chooseWinner(lpNm(11.5), { era: "modern" }).winnerId, "nm", "modern allows 15%");
    assert.equal(chooseWinner(lpNm(11.51), { era: "modern" }).winnerId, "lp");
    for (const [worse, better] of [["moderately-played", "lightly-played"], ["heavily-played", "moderately-played"]] as const) {
        assert.equal(chooseWinner([copy("worse", worse, 10), copy("better", better, 13)]).winnerId, "better", "lower vintage steps allow 30%");
        assert.equal(chooseWinner([copy("worse", worse, 10), copy("better", better, 13.01)]).winnerId, "worse");
    }
});

test("sets are split into eras; every benchmark card is vintage", () => {
    for (const set of ["Base Set", "Team Rocket", "Neo Genesis", "Skyridge"]) assert.equal(eraOf(set), "vintage");
    for (const set of ["Evolving Skies", "151", "Celebrations", ""]) assert.equal(eraOf(set), "modern");
    assert.ok(AUDIT_CARDS.every(card => card.era === "vintage"));
});

test("the rule's order is its winner, then the winner without that copy", () => {
    const rows = [copy("mp", "moderately-played", 10), copy("lp", "lightly-played", 12), copy("lp-high", "lightly-played", 40),
        copy("veto", "near-mint", 5, true)];
    assert.deepEqual(rankCopies(rows), ["lp", "mp", "lp-high"]);
    assert.deepEqual(rankCopies(rows, {}, 2), ["lp", "mp"]);
    assert.deepEqual(rankCopies([]), []);
});

test("a per-step premium table replaces the flat premium for the steps it names", () => {
    const rows = [copy("lp", "lightly-played", 10), copy("nm", "near-mint", 15.5)];
    assert.equal(chooseWinner(rows, { premiumPercent: 25 }).winnerId, "lp");
    assert.equal(chooseWinner(rows, { stepPremiums: PREMIUM_PRESETS.vintage }).winnerId, "nm");
    assert.equal(chooseWinner(rows, { stepPremiums: PREMIUM_PRESETS.modern }).winnerId, "lp");
    // A step the table leaves out falls back to the flat premium.
    assert.equal(chooseWinner(rows, { stepPremiums: { "lightly-played": 35 }, premiumPercent: 60 }).winnerId, "nm");
    // An empty table is the flat rule.
    assert.equal(chooseWinner(rows, { stepPremiums: {} }).winnerId, "lp");
});

test("per-step premiums compound across steps and are measured from the cheapest copy", () => {
    // MP to NM under the vintage table: 1.30 * 1.65 = 2.145, so $10.00 allows $21.45.
    assert.equal(scheduledLimitCents(10, "moderately-played", "near-mint", PREMIUM_PRESETS.vintage), 2145);
    const rows = [copy("mp", "moderately-played", 10), copy("nm", "near-mint", 21.45), copy("nm-high", "near-mint", 21.46)];
    const result = chooseWinner(rows, { stepPremiums: PREMIUM_PRESETS.vintage });
    assert.equal(result.winnerId, "nm");
    // One cent over the limit: not a qualifying upgrade, so not a tie either.
    assert.deepEqual(result.ties, []);
    assert.throws(() => scheduledLimitCents(10, "near-mint", "lightly-played", {}), RangeError);
    assert.throws(() => scheduledLimitCents(10, "lightly-played", "near-mint", { "near-mint": -5 }), RangeError);
});

test("empty input has no winner and invalid settings are refused", () => {
    assert.equal(chooseWinner([]).winnerId, null);
    assert.throws(() => chooseWinner([], { premiumPercent: -1 }), RangeError);
    assert.throws(() => chooseWinner([], { premiumPercent: Number.NaN }), RangeError);
    assert.throws(() => chooseWinner([copy("a", "mint", 1), copy("a", "mint", 2)]), /appears twice/);
    assert.throws(() => upgradeLimitCents(10, 1.5), RangeError);
});
