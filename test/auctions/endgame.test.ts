import { test } from "node:test";
import assert from "node:assert/strict";
import { ENDGAME_FEATURES, MIN_HOLDOUT, endgameFeatures, fitEndgame, predictEndgame, type EndgameObservation } from "../../shared/auctions/endgame.ts";

// Synthetic auctions only.

function random(seed: number) {
    let state = seed >>> 0;
    return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
}

test("features describe how far the bidding has come, how many bid and how long is left", () => {
    const early = endgameFeatures({ usual: 100, currentBid: 20, bids: 0, minutesLeft: 600 });
    const late = endgameFeatures({ usual: 100, currentBid: 95, bids: 14, minutesLeft: 3 });
    assert.equal(early.length, ENDGAME_FEATURES.length);
    const at = (name: typeof ENDGAME_FEATURES[number]) => ENDGAME_FEATURES.indexOf(name);
    assert.equal(early[at("intercept")], 1);
    assert.ok(Math.abs(early[at("gap")]! - Math.log(0.2)) < 1e-12);
    assert.equal(early[at("hasBids")], 0);
    assert.equal(late[at("hasBids")], 1);
    assert.ok(late[at("closeness")]! > 0.9 && early[at("closeness")]! < 0.1);
    // A $0.01 opening bid can't send the gap to minus infinity.
    assert.ok(Number.isFinite(endgameFeatures({ usual: 500, currentBid: 0.01, bids: 0, minutesLeft: 60 })[at("gap")]!));
});

/** A world where the end price leans on the current bid as the end nears: final = usual^(1-c) · bid^c · noise. */
function world(count: number, seed = 3): EndgameObservation[] {
    const next = random(seed), rows: EndgameObservation[] = [];
    for (let i = 0; i < count; i++) {
        const usual = 50 + next() * 450, minutesLeft = Math.floor(next() * 600), bids = Math.floor(next() * 20);
        const closeness = 1 / (1 + minutesLeft / 60);
        const currentBid = usual * (0.3 + next() * 0.9) * (bids ? 1 : 0.5);
        const final = Math.exp((1 - closeness) * Math.log(usual * 0.91) + closeness * Math.log(Math.max(currentBid, usual * 0.3)) + (next() - 0.5) * 0.1);
        rows.push({ usual, currentBid, bids, minutesLeft, nextBid: currentBid + 1, final, seenAt: new Date(Date.UTC(2026, 11, 1) + i * 3_600_000).toISOString() });
    }
    return rows;
}

test("with too few settled auctions the model stays off", () => {
    const fit = fitEndgame(world(20));
    assert.equal(fit.active, false);
    assert.match(fit.reason, /settled/);
});

test("the model switches on only when it beats the plain ×0.91 on the latest auctions", () => {
    const fit = fitEndgame(world(400));
    assert.ok(fit.holdout.count >= MIN_HOLDOUT);
    assert.ok(fit.holdout.model.medianMiss! < fit.holdout.plain.medianMiss!, JSON.stringify(fit.holdout));
    assert.equal(fit.active, true);
    // A world where the bids say nothing and auctions end at the usual price: the model can't win and stays off.
    const noise = world(400, 9).map((row, i) => ({ ...row, final: row.usual * Math.exp(((i * 7919) % 100) / 1000 - 0.05) }));
    const flat = fitEndgame(noise);
    assert.equal(flat.active, false);
});

test("an end-game prediction is a range around the middle, never under the next bid", () => {
    const fit = fitEndgame(world(400));
    const view = predictEndgame(fit.model!, { usual: 200, currentBid: 150, bids: 8, minutesLeft: 2, nextBid: 152.5 });
    assert.ok(view.range.low <= view.predicted && view.predicted <= view.range.high);
    assert.ok(view.range.low >= 153);
    // Two minutes left on a $150 bid: the end lands near the bid, not near $182 (200 × 0.91).
    assert.ok(view.predicted < 175, String(view.predicted));
    const floored = predictEndgame(fit.model!, { usual: 200, currentBid: 400, bids: 30, minutesLeft: 1, nextBid: 405 });
    assert.ok(floored.predicted >= 405 && floored.range.low >= 405);
});
