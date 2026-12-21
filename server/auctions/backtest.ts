import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { estimateValue } from "../value/estimate.ts";
import { titleCondition } from "../value/condition.ts";
import { AUCTION_FACTOR } from "../../shared/auctions/predict.ts";
import { FEATURES, auctionFeatures, pinball, quantileRegression, ridge, svdImpute, type Vector } from "../../shared/auctions/model.ts";
import type { CheckedSale, SoldSale, ValueTarget } from "../../shared/market-value.ts";

// The auction backtest, rerunnable as saved sales grow. It replays each saved auction sale as a lookup on
// the day it ended (only sales from earlier days), so nothing it scores could have been seen in advance.
// Real sales are read from the local data directory and never leave it; the repository has only this code.
//   node --import tsx server/auctions/backtest.ts [data dir] [cut date]
// Compares, on auctions ending on or after the cut, fit on the ones before it:
//   plain      sold value × AUCTION_FACTOR (what the page shows), with a band from the earlier misses
//   ridge      log(price ÷ value) on every feature (shared/auctions/model.ts), penalty picked on a later slice of the earlier data
//   quantile   the same features at the 25th, 50th and 75th percentile
//   ladder     the grade ladder: the grade's value filled from the card's other grades (two-way and rank-2 SVD)

export interface BacktestRow { series: string; card: string; scope: string; graded: boolean; endsOn: string; price: number; value: number; salesUsed: number; features: Vector | null }
type Sale = SoldSale & { condition: string | null };

const LOT = /\b(?:lot|bundle|playset|binder|set of|\d+\s?x|x\s?\d+|\d+\s?cards)\b/i;
const ALTERED = /\b(?:proxy|replica|custom|fan[\s-]?art|orica|fake|altered|trimmed|signed|auto(?:graph(?:ed)?)?|sketch|remarque|reprint|metal|jumbo|oversized?)\b/i;
const LANGUAGE = /\b(?:japanese|japan|jpn|jp|korean|kor|chinese|german|french|italian|spanish|portuguese|thai|indonesian)\b/i;
const SLAB = /\b(?:psa|cgc|bgs|beckett|sgc|tag|ace)\s*(?:gem\s*mint\s*|mint\s*)?\d{1,2}(?:\.5)?\b|\bgraded\b|\bslab/i;
const dayBefore = (day: string) => new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);
const median = (values: number[]) => {
    const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
};
const quantile = (values: number[], q: number) => { const sorted = [...values].sort((a, b) => a - b); return sorted[Math.floor(q * (sorted.length - 1))]!; };
const dot = (a: Vector, b: Vector) => a.reduce((sum, value, i) => sum + value * b[i]!, 0);

/** Series key "card:scope" ("12927:PSA-9", "12927:raw") → the sales that can price it: USD, one copy each, no lots, proxies or foreign copies. */
export function cleanSeries(scope: string, sales: readonly SoldSale[]): Sale[] {
    const graded = scope !== "raw", seen = new Set<string>();
    return sales.filter(sale => sale.currency === "USD" && sale.price > 0 && !LOT.test(sale.title) && !ALTERED.test(sale.title) && !LANGUAGE.test(sale.title)
        && (graded || (!sale.grader && !SLAB.test(sale.title))))
        .filter(sale => { const key = sale.itemId ?? `id:${sale.id}`; if (seen.has(key)) return false; seen.add(key); return true; })
        .map(sale => ({ ...sale, condition: graded ? null : titleCondition(sale.title) ?? "unknown" }));
}

/** The plain value a lookup on `endsOn` would have shown (sales before that day), optionally from only the newest `keep`. */
export function valueOn(scope: string, sales: readonly Sale[], endsOn: string, condition: string | null, keep = Infinity) {
    const graded = scope !== "raw";
    const prior = sales.filter(sale => sale.soldOn < endsOn && (graded || sale.condition === condition)).sort((a, b) => b.soldOn.localeCompare(a.soldOn)).slice(0, keep);
    const checked = prior.map(sale => ({ ...sale, counted: true, reason: null, note: null, graph: true, weight: 0, conditionFrom: graded ? null : "title" })) as CheckedSale[];
    const [grader, grade] = scope.split("-");
    const target: ValueTarget = graded ? { kind: "graded", grader: grader as never, grade: grade!, qualifier: null } : { kind: "raw", condition: condition as never };
    const estimate = estimateValue(checked, target, dayBefore(endsOn));
    return { price: estimate.price, salesUsed: estimate.salesUsed, prior };
}

/** One row per auction sale with a value the day it ended (raw: only titles that state a condition, as the photo check would give). */
export function buildRows(series: Record<string, readonly SoldSale[]>): BacktestRow[] {
    const rows: BacktestRow[] = [];
    for (const [key, raw] of Object.entries(series)) {
        const [card, scope] = key.split(":") as [string, string], graded = scope !== "raw", sales = cleanSeries(scope, raw);
        for (const sale of sales) {
            if (sale.saleType !== "auction" || (!graded && sale.condition === "unknown")) continue;
            const { price, salesUsed, prior } = valueOn(scope, sales, sale.soldOn, sale.condition);
            if (price === null) continue;
            const features = auctionFeatures({ prior: prior.map(row => ({ price: row.price, soldOn: row.soldOn, auction: row.saleType === "auction" })), value: price, endsOn: sale.soldOn, graded });
            rows.push({ series: key, card, scope, graded, endsOn: sale.soldOn, price: sale.price, value: price, salesUsed, features });
        }
    }
    return rows;
}

/** Median miss and lean as shares of the real price, the share within 25%, and how often the range held the price. */
export function score(rows: readonly BacktestRow[], predict: (row: BacktestRow) => number | null, range?: (row: BacktestRow) => [number, number]) {
    const answered = rows.filter(row => predict(row) !== null);
    if (!answered.length) return { n: 0, answered: 0, medianMiss: null, within25: null, bias: null, inRange: null };
    const lean = answered.map(row => (predict(row)! - row.price) / row.price), miss = lean.map(Math.abs);
    return { n: rows.length, answered: answered.length, medianMiss: median(miss), within25: miss.filter(value => value <= 0.25 + 1e-12).length / answered.length, bias: median(lean),
        inRange: range ? answered.filter(row => { const [low, high] = range(row); return row.price >= low && row.price <= high; }).length / answered.length : null };
}

const GRID = [0.03, 0.1, 0.3, 1, 3, 10, 30, 100];
const target = (row: BacktestRow) => Math.log(row.price / row.value);

/** Fit on rows ending before `cut`, score on the rest: plain, ridge and quantile regression. */
export function regressionReport(all: readonly BacktestRow[], cut: string) {
    const rows = all.filter(row => row.features), train = rows.filter(row => row.endsOn < cut), test = rows.filter(row => row.endsOn >= cut);
    const inner = quantile(train.map(row => Date.parse(row.endsOn)), 0.7);
    const fitPart = train.filter(row => Date.parse(row.endsOn) < inner), checkPart = train.filter(row => Date.parse(row.endsOn) >= inner);
    const X = (list: readonly BacktestRow[]) => list.map(row => row.features!), Y = (list: readonly BacktestRow[]) => list.map(target);
    const pick = (score: (lambda: number) => number) => GRID.reduce((best, lambda) => (score(lambda) < score(best) ? lambda : best), GRID[0]!);
    const ridgeLambda = pick(lambda => { const beta = ridge(X(fitPart), Y(fitPart), lambda); return median(checkPart.map(row => Math.abs(Math.exp(dot(row.features!, beta) - target(row)) - 1))); });
    const ridgeBeta = ridge(X(train), Y(train), ridgeLambda);
    const quantileLambda = pick(lambda => { const beta = quantileRegression(X(fitPart), Y(fitPart), 0.5, lambda); return checkPart.reduce((sum, row) => sum + pinball(target(row) - dot(row.features!, beta), 0.5), 0); });
    const [q25, q50, q75] = [0.25, 0.5, 0.75].map(tau => quantileRegression(X(train), Y(train), tau, quantileLambda)) as [Vector, Vector, Vector];
    const plainMisses = train.map(row => Math.log(row.price / (AUCTION_FACTOR * row.value)));
    const [below, above] = [quantile(plainMisses, 0.25), quantile(plainMisses, 0.75)];
    const groups = { all: test, slab: test.filter(row => row.graded), raw: test.filter(row => !row.graded) };
    const each = (predict: (row: BacktestRow) => number, range?: (row: BacktestRow) => [number, number]) =>
        Object.fromEntries(Object.entries(groups).map(([name, list]) => [name, score(list, predict, range)]));
    return {
        train: train.length, test: test.length, cut,
        plain: each(row => AUCTION_FACTOR * row.value, row => [AUCTION_FACTOR * row.value * Math.exp(below), AUCTION_FACTOR * row.value * Math.exp(above)]),
        ridge: each(row => row.value * Math.exp(dot(row.features!, ridgeBeta))),
        quantile: each(row => row.value * Math.exp(dot(row.features!, q50)), row => {
            const [low, high] = [q25, q75].map(beta => row.value * Math.exp(dot(row.features!, beta))).sort((a, b) => a - b); return [low!, high!];
        }),
        coefficients: { features: FEATURES, ridge: ridgeBeta, q25, q50, q75, ridgeLambda, quantileLambda },
        plainBand: [Math.exp(below), Math.exp(above)],
    };
}

/** The grade ladder on slabs whose grade had `enough` earlier sales: hide the grade, fill it from the card's other grades and raw Near Mint. */
export function ladderReport(series: Record<string, readonly SoldSale[]>, rows: readonly BacktestRow[], enough = 5) {
    const cleaned = Object.fromEntries(Object.entries(series).map(([key, sales]) => [key, cleanSeries(key.split(":")[1]!, sales)]));
    const slabSeries = Object.keys(cleaned).filter(key => !key.endsWith(":raw") && cleaned[key]!.length);
    const cards = [...new Set(slabSeries.map(key => key.split(":")[0]!))], columns = [...new Set(slabSeries.map(key => key.split(":")[1]!))].sort().concat("raw-NM");
    const memo = new Map<string, number | null>();
    const cell = (card: string, column: string, day: string) => {
        const key = `${card}|${column}|${day}`;
        if (!memo.has(key)) {
            const found = column === "raw-NM" ? valueOn("raw", cleaned[`${card}:raw`] ?? [], day, "NM") : valueOn(column, cleaned[`${card}:${column}`] ?? [], day, null);
            memo.set(key, found.price !== null && found.salesUsed >= enough ? Math.log(found.price) : null);
        }
        return memo.get(key)!;
    };
    const fill = (row: BacktestRow, method: "two-way" | "svd-2") => {
        const table = cards.map(card => columns.map(column => (card === row.card && column === row.scope ? null : cell(card, column, row.endsOn))));
        const i = cards.indexOf(row.card), j = columns.indexOf(row.scope);
        if (!table[i]!.some(value => value !== null) || table.filter(line => line[j] !== null).length < 2) return null;
        if (method === "svd-2") return Math.exp(svdImpute(table, 2)[i]![j]!);
        // Two-way: log price = card level + grade step, by alternating means over the known cells.
        const level = cards.map(() => 0), step = columns.map(() => 0);
        const mean = (values: number[]) => (values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0);
        for (let round = 0; round < 200; round++) {
            cards.forEach((_, r) => { level[r] = mean(table[r]!.flatMap((value, c) => (value === null ? [] : [value - step[c]!]))); });
            columns.forEach((_, c) => { step[c] = mean(table.flatMap((line, r) => (line[c] === null ? [] : [line[c]! - level[r]!]))); });
        }
        return Math.exp(level[i]! + step[j]!);
    };
    const eligible = rows.filter(row => row.graded && row.salesUsed >= enough);
    const twoWay = eligible.map(row => fill(row, "two-way")), svd = eligible.map(row => fill(row, "svd-2"));
    const at = (list: (number | null)[]) => (row: BacktestRow) => { const value = list[eligible.indexOf(row)]; return value == null ? null : AUCTION_FACTOR * value; };
    const thin = (k: number) => { const values = eligible.map(row => valueOn(row.scope, cleaned[row.series]!, row.endsOn, null, k).price); return at(values); };
    return {
        slabs: eligible.length, cards: cards.length, grades: columns.length,
        plainAllSales: score(eligible, row => AUCTION_FACTOR * row.value),
        ladderTwoWay: score(eligible, at(twoWay)), ladderSvd2: score(eligible, at(svd)),
        plainOneSale: score(eligible, thin(1)), plainThreeSales: score(eligible, thin(3)),
    };
}

/** Every saved value-sales record in a file cache directory, as "card:scope" series. */
export async function loadSeries(cacheDir: string): Promise<Record<string, SoldSale[]>> {
    const series: Record<string, SoldSale[]> = {};
    for (const name of await fs.readdir(cacheDir)) {
        const text = await fs.readFile(path.join(cacheDir, name), "utf8");
        if (!text.startsWith('{"key":"value-sales:')) continue;
        const entry = JSON.parse(text) as { key: string; data: { sales?: SoldSale[] } };
        const [, , card, scope] = entry.key.split(":");
        if (entry.data.sales?.length) series[`${card}:${scope}`] = [...(series[`${card}:${scope}`] ?? []), ...entry.data.sales];
    }
    return series;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
    const dataDir = process.argv[2] ?? process.env.POKEMON_FLIPPER_DATA_DIR ?? "data";
    const series = await loadSeries(path.join(dataDir, "price-cache"));
    const rows = buildRows(series);
    const dates = rows.map(row => row.endsOn).sort();
    const cut = process.argv[3] ?? dates[Math.floor(0.6 * dates.length)]!;
    console.log(JSON.stringify({ series: Object.keys(series).length, auctions: rows.length, regression: regressionReport(rows, cut), ladder: ladderReport(series, rows) }, null, 1));
}
