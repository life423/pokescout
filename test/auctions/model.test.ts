import { test } from "node:test";
import assert from "node:assert/strict";
import {
    FEATURES, auctionFeatures, choleskySolve, jacobiEigen, predictRange, quantileRegression, ridge, svdImpute, truncatedSvd,
    type PriorSale, type RangeModel,
} from "../../shared/auctions/model.ts";

// Synthetic data only: the repository is public, real sales stay out of it.

/** A seeded generator, so every run sees the same "random" numbers. */
function random(seed: number) {
    let state = seed >>> 0;
    return () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
}
const close = (actual: number, expected: number, tolerance: number, label = "") =>
    assert.ok(Math.abs(actual - expected) <= tolerance, `${label} ${actual} is not within ${tolerance} of ${expected}`);

test("Cholesky solves a symmetric positive definite system", () => {
    const x = choleskySolve([[4, 2, 0.4], [2, 5, 1], [0.4, 1, 3]], [1, 2, 3]);
    const back = [4 * x[0]! + 2 * x[1]! + 0.4 * x[2]!, 2 * x[0]! + 5 * x[1]! + x[2]!, 0.4 * x[0]! + x[1]! + 3 * x[2]!];
    back.forEach((value, index) => close(value, [1, 2, 3][index]!, 1e-9));
});

test("ridge recovers the coefficients of noiseless data and never shrinks the intercept", () => {
    const next = random(7), X: number[][] = [], y: number[] = [];
    for (let i = 0; i < 60; i++) { const a = next() * 4 - 2, b = next() * 2; X.push([1, a, b]); y.push(3 + 1.5 * a - 0.5 * b); }
    const fit = ridge(X, y, 1e-9);
    close(fit[0]!, 3, 1e-6); close(fit[1]!, 1.5, 1e-6); close(fit[2]!, -0.5, 1e-6);
    // A huge penalty pulls the slopes to zero; the intercept becomes the mean of y.
    const flat = ridge(X, y, 1e9);
    close(flat[1]!, 0, 1e-4); close(flat[2]!, 0, 1e-4);
    close(flat[0]!, y.reduce((sum, value) => sum + value, 0) / y.length, 1e-3);
});

test("weighted ridge follows the heavily weighted rows", () => {
    const X = [[1, 0], [1, 1], [1, 2], [1, 3]], y = [0, 1, 2, 30];
    const heavy = ridge(X, y, 1e-9, [1000, 1000, 1000, 1e-6]);
    close(heavy[0]!, 0, 1e-3); close(heavy[1]!, 1, 1e-3);
});

test("quantile regression finds the 25th, 50th and 75th percentile lines", () => {
    // y = 1 + 2x + noise uniform on [-1, 1]: the τ line sits at 1 + 2x + (2τ - 1).
    const next = random(11), X: number[][] = [], y: number[] = [];
    for (let i = 0; i < 4000; i++) { const x = next() * 3; X.push([1, x]); y.push(1 + 2 * x + (next() * 2 - 1)); }
    for (const tau of [0.25, 0.5, 0.75]) {
        const [intercept, slope] = quantileRegression(X, y, tau);
        close(intercept!, 1 + 2 * tau - 1, 0.08, `τ ${tau} intercept`);
        close(slope!, 2, 0.05, `τ ${tau} slope`);
        const below = X.filter((row, i) => y[i]! < intercept! + slope! * row[1]!).length / X.length;
        close(below, tau, 0.02, `τ ${tau} share below`);
    }
});

test("Jacobi finds the eigenvalues and eigenvectors of a symmetric matrix", () => {
    const A = [[2, 1, 0], [1, 2, 1], [0, 1, 2]];
    const { values, vectors } = jacobiEigen(A);
    const expected = [2 + Math.SQRT2, 2, 2 - Math.SQRT2];
    values.forEach((value, index) => close(value, expected[index]!, 1e-9));
    for (let k = 0; k < 3; k++) {
        const v = vectors.map(row => row[k]!);
        const Av = A.map(row => row.reduce((sum, a, j) => sum + a * v[j]!, 0));
        Av.forEach((value, i) => close(value, values[k]! * v[i]!, 1e-9));
    }
});

test("truncated SVD of a rank-one matrix gives back the matrix", () => {
    const u = [1, 2, 3, 4], v = [0.5, -1, 2];
    const M = u.map(a => v.map(b => a * b));
    const { U, S, V } = truncatedSvd(M, 1);
    M.forEach((row, i) => row.forEach((value, j) => close(U[i]![0]! * S[0]! * V[j]![0]!, value, 1e-9)));
    close(S[0]!, Math.hypot(...u) * Math.hypot(...v), 1e-9);
});

test("the grade ladder fills a missing grade from the card's level and the grade's step", () => {
    // log price = card level + grade step: rank two (a column of ones and the steps).
    const levels = [3, 4.2, 5.1, 2.4, 6], steps = [0, 0.6, 1.3, 2.4];
    const full = levels.map(level => steps.map(step => level + step));
    const holes: (number | null)[][] = full.map(row => [...row]);
    holes[0]![3] = null; holes[2]![1] = null; holes[4]![0] = null; holes[3]![2] = null;
    const filled = svdImpute(holes, 2);
    full.forEach((row, i) => row.forEach((value, j) => close(filled[i]![j]!, value, 1e-3, `cell ${i},${j}`)));
    // Known cells are never moved.
    assert.equal(filled[1]![1], full[1]![1]);
});

const day = (offset: number) => new Date(Date.UTC(2026, 10, 1) + offset * 86_400_000).toISOString().slice(0, 10);
const history = (prices: [offset: number, price: number, auction: boolean][]): PriorSale[] =>
    prices.map(([offset, price, auction]) => ({ soldOn: day(offset), price, auction }));

test("features need three sales in the window and use only sales before the auction ends", () => {
    assert.equal(auctionFeatures({ prior: history([[1, 100, false], [2, 100, true]]), value: 100, endsOn: day(20), graded: true }), null);
    const before = auctionFeatures({ prior: history([[1, 100, false], [2, 100, true], [3, 100, false]]), value: 100, endsOn: day(20), graded: true });
    const withLater = auctionFeatures({ prior: history([[1, 100, false], [2, 100, true], [3, 100, false], [20, 500, true], [25, 900, true]]), value: 100, endsOn: day(20), graded: true });
    assert.deepEqual(withLater, before);
    assert.equal(before!.length, FEATURES.length);
    assert.equal(before![FEATURES.indexOf("intercept")], 1);
    assert.equal(before![FEATURES.indexOf("graded")], 1);
});

test("features see a card's auction discount, its trend and its spread", () => {
    const value = 100;
    const steady: [number, number, boolean][] = Array.from({ length: 12 }, (_, i) => [i * 4, 100, i % 2 === 0]);
    const cheapAuctions: [number, number, boolean][] = steady.map(([offset, , auction]) => [offset, auction ? 80 : 110, auction]);
    const rising: [number, number, boolean][] = steady.map(([offset, , auction]) => [offset, 70 * Math.exp(offset / 60), auction]);
    const flat = auctionFeatures({ prior: history(steady), value, endsOn: day(50), graded: false })!;
    const cheap = auctionFeatures({ prior: history(cheapAuctions), value, endsOn: day(50), graded: false })!;
    const up = auctionFeatures({ prior: history(rising), value, endsOn: day(50), graded: false })!;
    const at = (name: typeof FEATURES[number]) => FEATURES.indexOf(name);
    close(flat[at("auctionGap")]!, 0, 1e-12); close(flat[at("trend")]!, 0, 1e-9); close(flat[at("spread")]!, 0, 1e-12);
    assert.ok(cheap[at("auctionGap")]! < -0.1, "auctions under the value show as a negative gap");
    assert.ok(cheap[at("spread")]! > 0);
    // 70·e^(t/60): the log price climbs 0.5 every 30 days.
    close(up[at("trend")]!, 0.5, 0.02, "trend per 30 days");
});

test("the range is the value scaled by each quantile's line, in order", () => {
    const zero = FEATURES.map(() => 0);
    const model: RangeModel = {
        p25: zero.map((_, i) => (i === 0 ? Math.log(0.8) : 0)),
        p50: zero.map((_, i) => (i === 0 ? Math.log(0.9) : 0)),
        p75: zero.map((_, i) => (i === 0 ? Math.log(1.05) : 0)),
    };
    const features = FEATURES.map((_, i) => (i === 0 ? 1 : 0.3));
    assert.deepEqual(predictRange(model, features, 200), { low: 160, mid: 180, high: 210 });
    // Crossed lines are put back in order instead of showing a range upside down.
    assert.deepEqual(predictRange({ p25: model.p75, p50: model.p50, p75: model.p25 }, features, 200), { low: 160, mid: 180, high: 210 });
});
