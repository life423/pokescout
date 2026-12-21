// The math behind the auction price range. Plain linear algebra, no libraries, so the server and the
// backtest run the same code:
//   • ridge regression (least squares with a penalty on every slope, never the intercept);
//   • linear quantile regression (the pinball loss, solved by iteratively reweighted least squares),
//     which gives the 25th, 50th and 75th percentile lines;
//   • Jacobi's eigenvalue method and a truncated SVD built on it, for the grade ladder;
//   • the features one auction is described by, all from sales that ended before it.
// Every model predicts the log of (ending price ÷ the card's sold value), so a coefficient means the
// same thing on a $20 card and a $2,000 one.

export type Vector = number[];
export type Matrix = number[][];

const dot = (a: readonly number[], b: readonly number[]) => a.reduce((sum, value, i) => sum + value * b[i]!, 0);

/** Solves A·x = b for a symmetric positive definite A (Cholesky: A = L·Lᵀ). */
export function choleskySolve(A: Matrix, b: Vector): Vector {
    const n = A.length, L: Matrix = Array.from({ length: n }, () => new Array<number>(n).fill(0));
    for (let i = 0; i < n; i++) {
        for (let j = 0; j <= i; j++) {
            let sum = A[i]![j]!;
            for (let k = 0; k < j; k++) sum -= L[i]![k]! * L[j]![k]!;
            if (i === j) {
                if (!(sum > 0)) throw new Error("The matrix is not positive definite.");
                L[i]![i] = Math.sqrt(sum);
            } else L[i]![j] = sum / L[j]![j]!;
        }
    }
    const z = new Array<number>(n).fill(0);
    for (let i = 0; i < n; i++) { let sum = b[i]!; for (let k = 0; k < i; k++) sum -= L[i]![k]! * z[k]!; z[i] = sum / L[i]![i]!; }
    const x = new Array<number>(n).fill(0);
    for (let i = n - 1; i >= 0; i--) { let sum = z[i]!; for (let k = i + 1; k < n; k++) sum -= L[k]![i]! * x[k]!; x[i] = sum / L[i]![i]!; }
    return x;
}

/**
 * Ridge regression: the β that minimizes Σ wᵢ(yᵢ − xᵢ·β)² + λ Σⱼ₌₁ βⱼ². Column 0 is the intercept and
 * is not penalized. Normal equations: (XᵀWX + λD)·β = XᵀWy, with D the identity minus its first entry.
 */
export function ridge(X: Matrix, y: Vector, lambda: number, weights?: Vector): Vector {
    const p = X[0]!.length, A: Matrix = Array.from({ length: p }, () => new Array<number>(p).fill(0)), b = new Array<number>(p).fill(0);
    X.forEach((row, i) => {
        const w = weights?.[i] ?? 1;
        for (let j = 0; j < p; j++) {
            b[j] += w * row[j]! * y[i]!;
            for (let k = 0; k <= j; k++) A[j]![k] += w * row[j]! * row[k]!;
        }
    });
    for (let j = 0; j < p; j++) for (let k = 0; k < j; k++) A[k]![j] = A[j]![k]!;
    // A whisker of penalty on the intercept too keeps the system solvable when a column is constant zero.
    for (let j = 0; j < p; j++) A[j]![j] += j === 0 ? 1e-12 : lambda;
    return choleskySolve(A, b);
}

/**
 * Linear quantile regression: the β that minimizes Σ ρτ(yᵢ − xᵢ·β) + λ Σⱼ₌₁ βⱼ², where ρτ(r) is τ·r above
 * the line and (τ − 1)·r below it. Solved by iteratively reweighted least squares: each round is a
 * weighted ridge with wᵢ = (τ or 1 − τ) ÷ |rᵢ|, which has the same minimum as the pinball loss.
 */
export function quantileRegression(X: Matrix, y: Vector, tau: number, lambda = 1e-6, iterations = 300): Vector {
    let beta = ridge(X, y, lambda);
    // The floor on |r| keeps the weights finite; it is small next to any price gap that matters (0.1%).
    const floor = 1e-3;
    for (let round = 0; round < iterations; round++) {
        const weights = X.map((row, i) => { const r = y[i]! - dot(row, beta); return (r >= 0 ? tau : 1 - tau) / Math.max(Math.abs(r), floor); });
        const next = ridge(X, y, lambda, weights);
        const moved = Math.max(...next.map((value, j) => Math.abs(value - beta[j]!)));
        beta = next;
        if (moved < 1e-9) break;
    }
    return beta;
}

/** The pinball (quantile) loss of one miss. */
export const pinball = (residual: number, tau: number) => residual >= 0 ? tau * residual : (tau - 1) * residual;

/** Eigenvalues (largest first) and eigenvectors (columns) of a symmetric matrix, by cyclic Jacobi rotations. */
export function jacobiEigen(input: Matrix, sweeps = 100): { values: Vector; vectors: Matrix } {
    const n = input.length, A = input.map(row => [...row]);
    const V: Matrix = Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => (i === j ? 1 : 0)));
    for (let sweep = 0; sweep < sweeps; sweep++) {
        let off = 0;
        for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) off += A[p]![q]! ** 2;
        if (off < 1e-24) break;
        for (let p = 0; p < n; p++) for (let q = p + 1; q < n; q++) {
            if (Math.abs(A[p]![q]!) < 1e-300) continue;
            // The rotation angle that zeroes A[p][q].
            const theta = (A[q]![q]! - A[p]![p]!) / (2 * A[p]![q]!);
            const t = Math.sign(theta || 1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
            const c = 1 / Math.sqrt(t * t + 1), s = t * c;
            for (let k = 0; k < n; k++) {
                const akp = A[k]![p]!, akq = A[k]![q]!;
                A[k]![p] = c * akp - s * akq; A[k]![q] = s * akp + c * akq;
            }
            for (let k = 0; k < n; k++) {
                const apk = A[p]![k]!, aqk = A[q]![k]!;
                A[p]![k] = c * apk - s * aqk; A[q]![k] = s * apk + c * aqk;
            }
            for (let k = 0; k < n; k++) {
                const vkp = V[k]![p]!, vkq = V[k]![q]!;
                V[k]![p] = c * vkp - s * vkq; V[k]![q] = s * vkp + c * vkq;
            }
        }
    }
    const order = Array.from({ length: n }, (_, i) => i).sort((a, b) => A[b]![b]! - A[a]![a]!);
    return { values: order.map(i => A[i]![i]!), vectors: V.map(row => order.map(i => row[i]!)) };
}

/** The top `rank` singular triplets of M (rows × columns): M ≈ U·diag(S)·Vᵀ, from the eigenvectors of MᵀM. */
export function truncatedSvd(M: Matrix, rank: number): { U: Matrix; S: Vector; V: Matrix } {
    const columns = M[0]!.length;
    const gram: Matrix = Array.from({ length: columns }, (_, i) => Array.from({ length: columns }, (_, j) => M.reduce((sum, row) => sum + row[i]! * row[j]!, 0)));
    const { values, vectors } = jacobiEigen(gram);
    const keep = Math.min(rank, columns);
    const S = values.slice(0, keep).map(value => Math.sqrt(Math.max(0, value)));
    const V = vectors.map(row => row.slice(0, keep));
    const U = M.map(row => S.map((sigma, k) => (sigma > 1e-12 ? dot(row, V.map(v => v[k]!)) / sigma : 0)));
    return { U, S, V };
}

/**
 * The grade ladder: fills the empty cells of a cards × grades table of log prices with a rank-`rank`
 * fit (hard impute: start from card mean + grade mean, then repeat SVD → put the fit in the empty cells).
 * Known cells are returned unchanged.
 */
export function svdImpute(table: (number | null)[][], rank: number, iterations = 500): Matrix {
    const columns = table[0]!.length;
    const known = (i: number, j: number) => table[i]![j] !== null && Number.isFinite(table[i]![j]);
    const all = table.flatMap((row, i) => row.filter((_, j) => known(i, j)) as number[]);
    const overall = all.reduce((sum, value) => sum + value, 0) / Math.max(1, all.length);
    const columnShift = Array.from({ length: columns }, (_, j) => {
        const values = table.map((row, i) => (known(i, j) ? row[j]! : null)).filter((value): value is number => value !== null);
        return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length - overall : 0;
    });
    const rowShift = table.map((row, i) => {
        const gaps = row.flatMap((value, j) => (known(i, j) ? [value! - overall - columnShift[j]!] : []));
        return gaps.length ? gaps.reduce((sum, value) => sum + value, 0) / gaps.length : 0;
    });
    let filled: Matrix = table.map((row, i) => row.map((value, j) => (known(i, j) ? value! : overall + rowShift[i]! + columnShift[j]!)));
    for (let round = 0; round < iterations; round++) {
        const { U, S, V } = truncatedSvd(filled, rank);
        let moved = 0;
        filled = filled.map((row, i) => row.map((value, j) => {
            if (known(i, j)) return value;
            const fit = S.reduce((sum, sigma, k) => sum + U[i]![k]! * sigma * V[j]![k]!, 0);
            moved = Math.max(moved, Math.abs(fit - value));
            return fit;
        }));
        if (moved < 1e-10) break;
    }
    return filled;
}

// ---------------------------------------------------------------------------------------------------
// Features: what is known about an auction's card the day it ends, from the same grade's or condition's
// earlier sales. Each is a log ratio or a small count, so the models stay scale-free.

export interface PriorSale { price: number; soldOn: string; auction: boolean }

export const FEATURES = ["intercept", "auctionGap", "recentGap", "trend", "spread", "volume", "level", "graded", "weekend"] as const;
export type Feature = typeof FEATURES[number];

const DAY = 86_400_000;
/** Sales further back than this say nothing about one auction. */
export const FEATURE_WINDOW_DAYS = 90;
const HALF_LIFE_DAYS = 45;
const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};
function weightedMedian(items: { value: number; weight: number }[]): number {
    const sorted = [...items].sort((a, b) => a.value - b.value), total = sorted.reduce((sum, item) => sum + item.weight, 0);
    let running = 0;
    for (const item of sorted) { running += item.weight; if (running >= total / 2) return item.value; }
    return sorted.at(-1)!.value;
}

/**
 * One auction's features, or null when fewer than three earlier sales fall in the window (the plain
 * method is used then). `value` is the sold value the plain method starts from; `endsOn` the day the
 * auction ends. Sales on or after that day are ignored, so a backtest can't see the future.
 *   auctionGap  log(earlier auctions' recency-weighted median ÷ value), shrunk toward 0 when there are few
 *   recentGap   log(the last 14 days' median ÷ value), shrunk the same way
 *   trend       slope of log price per 30 days over the last 60 (weighted least squares), clipped to ±0.5
 *   spread      robust spread of log(price ÷ value): 1.4826 × the median absolute deviation, capped at 1
 *   volume      log(1 + sales in the last 30 days)
 *   level       log₁₀(value) − 2: how far the card is from $100
 *   graded      1 for a slab
 *   weekend     1 when the auction ends on a Saturday or Sunday (UTC)
 */
export function auctionFeatures({ prior, value, endsOn, graded }: { prior: readonly PriorSale[]; value: number; endsOn: string; graded: boolean }): Vector | null {
    if (!(value > 0)) return null;
    const end = Date.parse(endsOn);
    const age = (sale: PriorSale) => (end - Date.parse(sale.soldOn)) / DAY;
    const window = prior.filter(sale => sale.price > 0 && age(sale) > 0 && age(sale) <= FEATURE_WINDOW_DAYS);
    if (window.length < 3) return null;
    const ratio = (price: number) => Math.log(price / value);
    const weight = (sale: PriorSale) => Math.pow(0.5, age(sale) / HALF_LIFE_DAYS);

    const auctions = window.filter(sale => sale.auction);
    const auctionGap = auctions.length ? ratio(weightedMedian(auctions.map(sale => ({ value: sale.price, weight: weight(sale) })))) * auctions.length / (auctions.length + 4) : 0;
    const recent = window.filter(sale => age(sale) <= 14);
    const recentGap = recent.length ? ratio(median(recent.map(sale => sale.price))) * recent.length / (recent.length + 3) : 0;

    let trend = 0;
    const trendSales = window.filter(sale => age(sale) <= 60);
    const ages = trendSales.map(age);
    if (trendSales.length >= 4 && Math.max(...ages) - Math.min(...ages) >= 7) {
        const X = trendSales.map(sale => [1, -age(sale) / 30]);
        const slope = ridge(X, trendSales.map(sale => Math.log(sale.price)), 0, trendSales.map(weight))[1]!;
        trend = Math.max(-0.5, Math.min(0.5, slope));
    }
    const logs = window.map(sale => ratio(sale.price)), center = median(logs);
    const spread = Math.min(1, 1.4826 * median(logs.map(entry => Math.abs(entry - center))));
    const volume = Math.log1p(window.filter(sale => age(sale) <= 30).length);
    const level = Math.log10(value) - 2;
    const weekday = new Date(end).getUTCDay();
    const features: Record<Feature, number> = {
        intercept: 1, auctionGap, recentGap, trend, spread, volume, level, graded: graded ? 1 : 0, weekend: weekday === 0 || weekday === 6 ? 1 : 0,
    };
    return FEATURES.map(name => features[name]);
}

/** The three quantile lines, each one coefficient per feature, in FEATURES order. */
export interface RangeModel { p25: Vector; p50: Vector; p75: Vector }

/** The likely ending range, whole dollars: value × e^(x·β) for each line, put in order if two lines cross. */
export function predictRange(model: RangeModel, features: Vector, value: number): { low: number; mid: number; high: number } {
    const [low, mid, high] = [model.p25, model.p50, model.p75].map(beta => value * Math.exp(dot(features, beta))).sort((a, b) => a - b);
    return { low: Math.round(low!), mid: Math.round(mid!), high: Math.round(high!) };
}
