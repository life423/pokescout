import type { CardPrinting, SoldSale } from "../../shared/market-value.ts";
import { CONDITION_CODES, type ConditionCode } from "../../shared/photo-grade.ts";
import { checkSales } from "../../server/value/clean.ts";
import type { TitleRead } from "../../server/value/condition.ts";
import { closedDayPrice } from "../../server/value/daily-estimate.ts";
import { estimateValue } from "../../server/value/estimate.ts";

/** The printing and optional title read must both have been available by observedAt.
 * Use the latest of their capture times and the sale's first known observation. */
export interface ObservedSale {
    printing: CardPrinting;
    sale: SoldSale;
    observedAt: string | null;
    read?: TitleRead;
}
type Options = { asOf: string; heldOutCatalogIds: ReadonlySet<string> };
type Point = Pick<CardPrinting, "catalogId" | "name" | "number" | "set" | "variant" | "edition" | "finish"> & {
    condition: ConditionCode; day: string; count: number; actual: number;
    last: number | null; median: number | null; weighted: number | null;
};
type Row = ObservedSale & { key: string; signature: string; seen: number };

function utc(time: string | null) {
    if (!time || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{1,3})?Z$/.test(time)) return NaN;
    const ms = Date.parse(time);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === time.slice(0, 10) ? ms : NaN;
}

function median(numbers: number[]) {
    const sorted = [...numbers].sort((a, b) => a - b);
    return (sorted[Math.floor((numbers.length - 1) / 2)]! + sorted[Math.floor(numbers.length / 2)]!) / 2;
}

// Apply each cutoff BEFORE deduplication. A later revision cannot suppress a known sale at an earlier cutoff.
function sample(rows: Row[], cutoff: number) {
    const unique = new Map<number, Row | null>();
    for (const row of rows) {
        if (row.seen >= cutoff) continue;
        const old = unique.get(row.sale.id);
        if (!old) {
            if (old === undefined) unique.set(row.sale.id, row);
        } else if (old.signature !== row.signature) unique.set(row.sale.id, null);
    }
    const result = new Map<string, Row[]>();
    for (const row of unique.values()) if (row) {
        const bucket = result.get(row.key) ?? [];
        bucket.push(row);
        result.set(row.key, bucket);
    }
    return result;
}

function history(rows: Row[]) {
    const sales = rows.map(r => r.sale), reads = new Map<number, TitleRead>();
    for (const r of rows) if (r.read) reads.set(r.sale.id, r.read);
    return { sales, reads };
}

function forecast(rows: Row[], card: CardPrinting, condition: ConditionCode, day: string) {
    const { sales, reads } = history(rows);
    const weighted = closedDayPrice(sales, card, condition, day, reads);
    // Reproduce the same retained sample (including window and outlier exclusions) for both controls.
    const target = { kind: "raw", condition } as const;
    const checked = checkSales(sales, card, target, reads);
    estimateValue(checked, target, day, reads);
    const kept = checked.filter(s => s.counted);
    if (!kept.length || weighted === null) return { count: 0, last: null, median: null, weighted: null };
    // Day precision gives no ordering within the most recent day.
    const last = kept.filter(s => s.soldOn === kept[0]!.soldOn);
    return { count: kept.length, last: median(last.map(s => s.price)), median: median(kept.map(s => s.price)), weighted };
}

function summary(points: Point[]) {
    const valid = points.filter(p => p.weighted !== null);
    const error = (key: "last" | "median" | "weighted") => valid.length ?
        median(valid.map(p => Math.abs(p[key]! - p.actual) * 100 / p.actual)) : null;
    return { outcomes: points.length, predicted: valid.length, last: error("last"), median: error("median"), weighted: error("weighted") };
}
const depth = (n: number) => n === 0 ? "0" : n < 3 ? "1-2" : n < 5 ? "3-4" : n < 10 ? "5-9" : "10+";

/** One walk-forward prediction per observed sale day, exact printing and raw condition.
 * As of 00:00 UTC, compare against the median on that day. Only closed outcomes visible
 * before asOf count. Summaries are median absolute percentage errors per predicted day.
 * Coverage is predicted / outcomes. Zero-history days abstain and stay in the denominator. */
export function comparePointInTime(input: readonly ObservedSale[], { asOf, heldOutCatalogIds }: Options) {
    const end = utc(asOf);
    if (!Number.isFinite(end)) throw new Error("A UTC scoring cutoff is required.");
    const rows: Row[] = [];
    for (const row of input) {
        const p = row.printing;
        if (!p.catalogId || heldOutCatalogIds.has(p.catalogId)) continue;
        const seen = utc(row.observedAt), s = row.sale;
        if (!(seen < end) || s.soldOn >= asOf.slice(0, 10) || !(utc(s.soldOn + "T00:00:00Z") <= seen) ||
            !Number.isSafeInteger(s.id) || s.id <= 0 || !Number.isFinite(s.price) || s.price <= 0 || s.grader || s.grade) continue;
        const key = JSON.stringify([p.catalogId, p.name, p.set, p.number, p.variant, p.edition, p.finish]);
        const signature = JSON.stringify([key, s.soldOn, s.itemId, s.price, s.currency, s.title, s.variant,
            s.attribution, s.saleType, s.sellerCountry, row.read]);
        rows.push({ ...row, seen, key, signature });
    }

    const points: Point[] = [];
    const outcomes = sample(rows, end);
    // A relisted item cannot independently validate its own earlier sale. Exclude
    // ambiguous labels only from scoring. Each past forecast still uses exactly
    // what was known then, including a sale later identified as a relist.
    const itemDates = new Map<string, string>();
    const repeated = new Set<string>();
    for (const group of outcomes.values()) for (const { sale } of group) {
        if (!sale.itemId) continue;
        const prior = itemDates.get(sale.itemId);
        if (prior && prior !== sale.soldOn) repeated.add(sale.itemId);
        itemDates.set(sale.itemId, sale.soldOn);
    }
    for (const day of [...new Set(rows.map(r => r.sale.soldOn))].sort()) {
        const past = sample(rows, Date.parse(day));
        for (const key of [...outcomes.keys()].sort()) {
            const group = outcomes.get(key)!;
            const { sales, reads } = history(group.filter(({ sale }) =>
                sale.soldOn === day && (!sale.itemId || !repeated.has(sale.itemId))));
            if (!sales.length) continue;
            const card = group[0]!.printing;
            const { catalogId, name, number, set, variant, edition, finish } = card;
            const checked = checkSales(sales, card, { kind: "raw", condition: "any" }, reads);
            for (const condition of CONDITION_CODES) {
                const actual = checked.filter(s => s.counted && s.condition === condition).map(s => s.price);
                if (!actual.length) continue;
                points.push({ catalogId, name, number, set, variant, edition, finish, day, condition, actual: median(actual),
                    ...forecast(past.get(key) ?? [], card, condition, day) });
            }
        }
    }
    return {
        points, overall: summary(points),
        byCondition: Object.fromEntries(CONDITION_CODES.map(c => [c, summary(points.filter(p => p.condition === c))])),
        byDepth: Object.fromEntries(["0", "1-2", "3-4", "5-9", "10+"].map(b => [b, summary(points.filter(p => depth(p.count) === b))])),
    };
}
