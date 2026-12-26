import { test } from "node:test";
import assert from "node:assert/strict";
import { FEATURES } from "../../shared/auctions/model.ts";
import { MIN_HOLDOUT, MIN_SETTLED, fitLearned, predictLearned, type LearnedRow } from "../../shared/auctions/learned.ts";

// Synthetic auctions only.

function random(seed: number) {
    let state = seed >>> 0;
    return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
}
const at = (name: typeof FEATURES[number]) => FEATURES.indexOf(name);

/** A world where a card's earlier auction gap carries over: final = usual · e^(0.8·gap) · noise. */
function world(count: number, seed = 3, carry = 0.8): LearnedRow[] {
    const next = random(seed);
    return Array.from({ length: count }, (_, i) => {
        const features = FEATURES.map(() => 0);
        features[at("intercept")] = 1;
        features[at("auctionGap")] = (next() - 0.5) * 0.8;
        features[at("graded")] = next() < 0.5 ? 1 : 0;
        features[at("volume")] = next() * 3;
        const usual = 50 + next() * 450;
        const final = usual * Math.exp(carry * features[at("auctionGap")]! + (next() - 0.5) * 0.06);
        const seenAt = new Date(Date.UTC(2026, 11, 1) + i * 3_600_000).toISOString();
        return { features, usual, plain: usual, final, seenAt, soldOn: seenAt.slice(0, 10) };
    });
}

test("with too few settled auctions the model stays off", () => {
    const fit = fitLearned(world(20));
    assert.equal(fit.active, false);
    assert.match(fit.reason, /settled/);
});

test("the model can switch on at the number of settled auctions it asks for", () => {
    assert.match(fitLearned(world(MIN_SETTLED - 1)).reason, /needs 60/);
    const fit = fitLearned(world(MIN_SETTLED));
    assert.equal(fit.holdout.count, MIN_HOLDOUT);
    assert.equal(fit.active, true, fit.reason);
});

test("an auction still running when the check starts can't teach the model it is checked against", () => {
    const rows = world(100), late = rows.map((row, i) => i < 70 ? { ...row, soldOn: "2026-12-14" } : row);
    const fit = fitLearned(late);
    assert.equal(fit.active, false);
    assert.match(fit.reason, /only 0 auctions ended before/);
});

test("the model switches on only when it beats the plain ×0.91 on the latest auctions", () => {
    const fit = fitLearned(world(400));
    assert.ok(fit.holdout.count >= MIN_HOLDOUT);
    assert.ok(fit.holdout.model.medianMiss! < fit.holdout.plain.medianMiss!, JSON.stringify(fit.holdout));
    assert.equal(fit.active, true);
    // A world where the history says nothing: auctions end at the usual price, give or take. It stays off.
    const flat = fitLearned(world(400, 9, 0));
    assert.equal(flat.active, false, JSON.stringify(flat.holdout));
});

test("a learned prediction is a range around the middle, from our data alone", () => {
    const fit = fitLearned(world(400));
    const features = FEATURES.map((_, i) => (i === at("intercept") ? 1 : 0));
    const cheap = [...features]; cheap[at("auctionGap")] = -0.3;
    const plain = predictLearned(fit.model!, features, 200), low = predictLearned(fit.model!, cheap, 200);
    assert.ok(plain.range.low <= plain.predicted && plain.predicted <= plain.range.high);
    // A card whose auctions have run 30% under its value is predicted lower.
    assert.ok(low.predicted < plain.predicted - 20, `${low.predicted} vs ${plain.predicted}`);
});
