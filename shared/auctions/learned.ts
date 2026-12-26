import { FEATURES, predictRange, quantileRegression, type RangeModel, type Vector } from "./model.ts";
import { median } from "../median.ts";

// The learned auction model, from our own data only (Andrew, Dec 21 2026: nothing that comes through our
// eBay API key). Each logged prediction keeps the sales-history features of model.ts (auction gap, recent
// gap, trend, spread, volume, price level, slab), all worked out from PKMNPrices sold sales; the
// price it really ended at also comes from PKMNPrices. Quantile regression at the 25th, 50th and 75th
// percentile of log(final ÷ usual), usual = sold value × AUCTION_FACTOR. It switches on only after enough
// auctions settle and only while it beats the plain method on the latest of them (time split).

export interface LearnedRow { features: Vector; usual: number; /** What the plain method says. */ plain: number; final: number; seenAt: string; soldOn: string }

/** Settled auctions needed before the model is fit at all, and the fewest of the latest ones held out to check it on. */
export const MIN_SETTLED = 60;
export const MIN_HOLDOUT = 20;
/** The model must beat the plain method's median miss by this much (a share of the price) to switch on. */
export const WIN_MARGIN = 0.005;
const HOLDOUT_SHARE = 0.3;
const LAMBDA = 3;

/** The likely end and the range about half land in, whole dollars. */
export function predictLearned(model: RangeModel, features: Vector, usual: number) {
    const { low, mid, high } = predictRange(model, features, usual);
    return { predicted: mid, range: { low, high } };
}

function accuracy(rows: readonly LearnedRow[], predict: (row: LearnedRow) => number) {
    if (!rows.length) return { medianMiss: null, within25: null };
    const miss = rows.map(row => Math.abs(predict(row) - row.final) / row.final);
    return { medianMiss: median(miss), within25: miss.filter(value => value <= 0.25).length / rows.length };
}
const fit = (rows: readonly LearnedRow[]): RangeModel => {
    const X = rows.map(row => row.features), y = rows.map(row => Math.log(row.final / row.usual));
    const [p25, p50, p75] = [0.25, 0.5, 0.75].map(tau => quantileRegression(X, y, tau, LAMBDA)) as [Vector, Vector, Vector];
    return { p25, p50, p75 };
};

export interface LearnedFit {
    active: boolean;
    reason: string;
    /** Fit on every settled auction when active; null otherwise. */
    model: RangeModel | null;
    settled: number;
    holdout: { count: number; model: ReturnType<typeof accuracy>; plain: ReturnType<typeof accuracy>; inRange: number | null };
}

/** Fits on the earlier settled auctions, scores the latest 30% (at least MIN_HOLDOUT) against the plain method, and refits on all of them when it
 * wins. An earlier auction that sold after the first held-out one was seen is left out: its price was not known yet. */
export function fitLearned(input: readonly LearnedRow[]): LearnedFit {
    const rows = input.filter(row => row.usual > 0 && row.final > 0 && row.features.length === FEATURES.length && row.features.every(Number.isFinite))
        .sort((a, b) => a.seenAt.localeCompare(b.seenAt));
    const plain = (row: LearnedRow) => Math.round(row.plain);
    const empty = { count: 0, model: accuracy([], plain), plain: accuracy([], plain), inRange: null };
    if (rows.length < MIN_SETTLED) return { active: false, reason: `${rows.length} settled auctions; the model needs ${MIN_SETTLED}`, model: null, settled: rows.length, holdout: empty };
    const cut = rows.length - Math.max(MIN_HOLDOUT, Math.ceil(rows.length * HOLDOUT_SHARE)), test = rows.slice(cut);
    const train = rows.slice(0, cut).filter(row => row.soldOn <= test[0]!.seenAt.slice(0, 10));
    if (train.length < MIN_SETTLED - MIN_HOLDOUT) return { active: false, reason: `only ${train.length} auctions ended before the ones to check it on`, model: null, settled: rows.length, holdout: empty };
    const trial = fit(train), views = test.map(row => predictLearned(trial, row.features, row.usual));
    const holdout = {
        count: test.length,
        model: accuracy(test, row => views[test.indexOf(row)]!.predicted),
        plain: accuracy(test, plain),
        inRange: views.filter((view, i) => test[i]!.final >= view.range.low && test[i]!.final <= view.range.high).length / test.length,
    };
    return holdout.model.medianMiss! + WIN_MARGIN < holdout.plain.medianMiss!
        ? { active: true, reason: "beats the plain method on the latest auctions", model: fit(rows), settled: rows.length, holdout }
        : { active: false, reason: "does not beat the plain method on the latest auctions", model: null, settled: rows.length, holdout };
}
