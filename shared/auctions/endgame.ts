import { quantileRegression, type RangeModel, type Vector } from "./model.ts";
import { AUCTION_FACTOR } from "./predict.ts";

// The end-game model (approved by Andrew, Dec 21 2026): where an auction ends, given what the bidding
// looks like when the search sees it. Near the end the current bid says a lot; hours out, little. So
// the model works in log(final ÷ usual), usual = sold value × AUCTION_FACTOR, and lets the weight on
// the current bid grow as the end nears (the gap × closeness term):
//   log(final ÷ usual) ≈ β₀ + β₁·gap + β₂·hasBids + β₃·log(1 + bids) + β₄·closeness + β₅·gap·closeness
//   gap = log(current bid ÷ usual), closeness = 1 ÷ (1 + minutes left ÷ 60)
// Fit by quantile regression at the 25th, 50th and 75th percentile on settled snapshots (our own
// searches' sightings with the price each auction really ended at). It switches on only after enough
// auctions settle and only while it beats the plain ×0.91 on the latest of them (time split).

export interface EndgameInput { usual: number; currentBid: number; bids: number; minutesLeft: number }
export interface EndgameObservation extends EndgameInput { nextBid: number; final: number; seenAt: string }

export const ENDGAME_FEATURES = ["intercept", "gap", "hasBids", "logBids", "closeness", "gapNear"] as const;
/** Settled sightings needed before the model is fit at all, and in the held-out latest slice. */
export const MIN_SETTLED = 60;
export const MIN_HOLDOUT = 20;
/** The model must beat the plain method's median miss by this much (a share of the price) to switch on. */
export const WIN_MARGIN = 0.005;
const HOLDOUT_SHARE = 0.3;
const LAMBDA = 0.1;

export function endgameFeatures({ usual, currentBid, bids, minutesLeft }: EndgameInput): Vector {
    const gap = Math.max(-4, Math.min(1.5, Math.log(Math.max(currentBid, usual * 0.01) / usual)));
    const closeness = 1 / (1 + Math.max(0, minutesLeft) / 60);
    const values: Record<typeof ENDGAME_FEATURES[number], number> = {
        intercept: 1, gap, hasBids: bids > 0 ? 1 : 0, logBids: Math.log1p(Math.max(0, bids)), closeness, gapNear: gap * closeness,
    };
    return ENDGAME_FEATURES.map(name => values[name]);
}

const dot = (a: Vector, b: Vector) => a.reduce((sum, value, i) => sum + value * b[i]!, 0);
const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};

/** The likely end, whole dollars, and the range about half land in; nothing under the next bid. */
export function predictEndgame(model: RangeModel, input: EndgameInput & { nextBid: number }) {
    const x = endgameFeatures(input), floor = Math.ceil(input.nextBid);
    const [low, mid, high] = [model.p25, model.p50, model.p75].map(beta => Math.max(Math.round(input.usual * Math.exp(dot(x, beta))), floor)).sort((a, b) => a - b);
    return { predicted: mid!, range: { low: low!, high: high! }, aboveUsual: floor > input.usual };
}

const plainPrediction = (row: EndgameObservation) => Math.max(Math.round(row.usual), Math.ceil(row.nextBid));
function accuracy(rows: readonly EndgameObservation[], predict: (row: EndgameObservation) => number) {
    if (!rows.length) return { medianMiss: null, within25: null };
    const miss = rows.map(row => Math.abs(predict(row) - row.final) / row.final);
    return { medianMiss: median(miss), within25: miss.filter(value => value <= 0.25).length / rows.length };
}
const fit = (rows: readonly EndgameObservation[]): RangeModel => {
    const X = rows.map(endgameFeatures), y = rows.map(row => Math.log(row.final / row.usual));
    const [p25, p50, p75] = [0.25, 0.5, 0.75].map(tau => quantileRegression(X, y, tau, LAMBDA)) as [Vector, Vector, Vector];
    return { p25, p50, p75 };
};

export interface EndgameFit {
    active: boolean;
    reason: string;
    /** Fit on every settled sighting when active; null otherwise. */
    model: RangeModel | null;
    settled: number;
    holdout: { count: number; model: ReturnType<typeof accuracy>; plain: ReturnType<typeof accuracy>; inRange: number | null };
}

/** Fits on the earlier 70% of settled sightings, scores the latest 30% against ×0.91, and refits on all of them when it wins. */
export function fitEndgame(observations: readonly EndgameObservation[]): EndgameFit {
    const rows = observations.filter(row => row.usual > 0 && row.final > 0 && Number.isFinite(row.currentBid) && Number.isFinite(row.minutesLeft))
        .sort((a, b) => a.seenAt.localeCompare(b.seenAt));
    const empty = { count: 0, model: accuracy([], plainPrediction), plain: accuracy([], plainPrediction), inRange: null };
    if (rows.length < MIN_SETTLED) return { active: false, reason: `${rows.length} settled auctions; the model needs ${MIN_SETTLED}`, model: null, settled: rows.length, holdout: empty };
    const cut = Math.floor(rows.length * (1 - HOLDOUT_SHARE)), train = rows.slice(0, cut), test = rows.slice(cut);
    const trial = fit(train);
    const views = test.map(row => predictEndgame(trial, row));
    const holdout = {
        count: test.length,
        model: accuracy(test, row => views[test.indexOf(row)]!.predicted),
        plain: accuracy(test, plainPrediction),
        inRange: views.filter((view, i) => test[i]!.final >= view.range.low && test[i]!.final <= view.range.high).length / test.length,
    };
    if (test.length < MIN_HOLDOUT) return { active: false, reason: `only ${test.length} recent auctions to check it on`, model: null, settled: rows.length, holdout };
    const wins = holdout.model.medianMiss! + WIN_MARGIN < holdout.plain.medianMiss!;
    return wins
        ? { active: true, reason: "beats the plain method on the latest auctions", model: fit(rows), settled: rows.length, holdout }
        : { active: false, reason: "does not beat the plain method on the latest auctions", model: null, settled: rows.length, holdout };
}

/** The plain method's usual price, for observations: sold value × AUCTION_FACTOR. */
export const usualOf = (soldValue: number) => soldValue * AUCTION_FACTOR;
