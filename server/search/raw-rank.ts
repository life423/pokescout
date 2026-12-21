import type { ConditionCode } from "../../shared/photo-grade.ts";
import { CONDITION_ORDER, type ConditionPrice } from "../../shared/market-value.ts";

// Inputs are from ONE exact raw printing after the normal identity, photo,
// seller and offer gates. No network, current clock, model calls or mutation.
export interface RawOffer {
    id: string; seller: string; price: number; shipping: number | null; total: number;
    band: ConditionCode; psa: number; cgc: number;
    limitedViews?: boolean;
    surface: number | null; corners: number | null; edges: number | null;
}
export interface RawSale { id: string; band: ConditionCode | null; day: string; price: number }
export interface SaleBand { band: ConditionCode; median: number; low: number; high: number; count: number }
const cents = (n: number) => Math.round(100 * n);
const valid = (n: number) => Number.isSafeInteger(cents(n)) && cents(n) > 0;
const textOrder = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;
const median = (sorted: number[]) => Math.round((sorted[Math.floor(sorted.length / 2)]! + sorted[Math.floor((sorted.length - 1) / 2)]!) / 2);

/** Input sales already passed the Value printing, currency, lot and raw-card
 * checks. Unknown condition cannot price a specific band. Conflicting copies
 * of one transaction are dropped independent of input order. */
export function uniqueSales(sales: readonly RawSale[]): RawSale[] {
    const unique = new Map<string, RawSale | null>();
    for (const s of sales) {
        if (!s.id?.trim() || !valid(s.price) || !Number.isFinite(Date.parse(s.day))) continue;
        const old = unique.get(s.id);
        if (old === undefined) unique.set(s.id, s);
        else if (old && (old.day !== s.day || old.price !== s.price || old.band !== s.band)) unique.set(s.id, null);
    }
    return [...unique.values()].filter((s): s is RawSale => s !== null);
}

// The provider reports a day, not a transaction time. A dated sale
// becomes historical evidence only once that entire UTC day has closed.
export const saleDay = (date: string) => Math.floor(Date.parse(date) / 86_400_000);

export function saleBands(sales: readonly RawSale[], asOf: string): SaleBand[] {
    const end = saleDay(asOf);
    const recent = uniqueSales(sales.filter(s => {
        const age = end - saleDay(s.day);
        return age >= 1 && age <= 90;
    }));
    return CONDITION_ORDER.flatMap(band => {
        const values = recent.flatMap(s => s.band === band ? [cents(s.price)] : []).sort((a,b) => a-b);
        if (values.length < 5) return [];
        const center = median(values);
        const clean = values.filter(n => n * 2 >= center && n <= 2 * center);
        if (clean.length < 5) return [];
        const low = clean[Math.floor((clean.length - 1) / 4)]! / 100;
        const high = clean[Math.ceil(3 * (clean.length - 1) / 4)]! / 100;
        if (high > low * 1.75) return [];
        return [{ band, median: median(clean) / 100, low, high, count: clean.length }];
    });
}
function quality(o: RawOffer) {
    // Use each cited area once. Unseen wear is a reason to prefer a clearer
    // offer at a similar total, never a defect or a change to its grade.
    return (o.surface == null ? 12 : 3 * o.surface) + (o.edges ?? 3) + (o.corners ?? 3);
}
function eligible(o: RawOffer) {
    return !!o.id && !!o.seller && valid(o.price) && valid(o.total) && o.shipping !== null &&
        Number.isFinite(o.shipping) && o.shipping >= 0 && cents(o.price) + cents(o.shipping) === cents(o.total) &&
        o.psa >= 1 && o.psa <= 10 && o.cgc >= 1 && o.cgc <= 10 && CONDITION_ORDER.includes(o.band);
}
const byPrice = (a: Pick<RawOffer, "total" | "id">, b: Pick<RawOffer, "total" | "id">) => cents(a.total) - cents(b.total) || textOrder(a.id, b.id);

/** The caller resolves the exact edition and finish. A TCGplayer quote
 * supplies relative pricing only. It never counts as another sale. */
export function conditionCurve(prices: readonly ConditionPrice[], asOf: string) {
    return CONDITION_ORDER.flatMap(condition => {
        const quotes = prices.filter(q => {
            const age = Date.parse(asOf) - Date.parse(q.asOf);
            return q.condition === condition && valid(q.price) && age >= 0 && age <= 14 * 86400000;
        }).sort((a,b) => Date.parse(b.asOf) - Date.parse(a.asOf) || textOrder(a.asOf, b.asOf));
        const first = quotes[0];
        if (!first || quotes.some(q => Date.parse(q.asOf) === Date.parse(first.asOf) && q.price !== first.price)) return [];
        return [first];
    });
}

/** Return all positions up to limit. Callers must verify new finalists using
 * the same live checks as the incumbent before recommending them to buyers. */
export function rankRaw(input: readonly RawOffer[], bands: readonly SaleBand[], limit = 5, references: readonly ConditionPrice[] = []) {
    const unique = new Map<string, RawOffer | null>();
    for (const row of input) {
        const normalized = { ...row, limitedViews: row.limitedViews ?? false };
        const prior = unique.get(row.id);
        if (prior === undefined) unique.set(row.id, normalized);
        else if (prior && (Object.keys(prior) as (keyof RawOffer)[]).some(key => normalized[key] !== prior[key])) {
            unique.set(row.id, null);
        }
    }
    // This is a general best-copy comparison. A low price cannot make
    // major wear a clean bargain or a reference price for sound copies.
    const pool = [...unique.values()].filter((o): o is RawOffer => !!o && eligible(o) &&
        o.band !== "DMG" && o.psa > 3 && o.cgc > 3 &&
        ![o.surface, o.corners, o.edges].includes(3)).sort(byPrice);
    const sold = new Map(bands.map(b => [b.band, b]));
    // A monotonic ladder avoids cycles in pairwise "within one grade" comparisons.
    // These bounded premiums are benchmark assumptions, never a market estimate.
    const reference = new Map(references.map(q => [q.condition, q.price]));
    const weights = new Map<ConditionCode, number>();
    let prior: ConditionCode | undefined, weight = 1;
    for (const band of [...CONDITION_ORDER].reverse()) {
        if (prior) {
            const worse = sold.get(prior), better = sold.get(band);
            const low = reference.get(prior), high = reference.get(band);
            const fallback = low && high && high >= low && high <= low * 3 ? high / low : 1.15;
            // One supported band can constrain, but never inflate, a reference
            // premium. Only compare two sold prices when both bands qualify.
            const ratio = worse && better ? better.median / worse.median
                : better && low && high ? Math.min(fallback, better.median / low)
                : worse && high && low ? Math.min(fallback, high / worse.median)
                : fallback;
            weight *= Math.max(1, Math.min(1.6, ratio));
        }
        weights.set(band, weight);
        prior = band;
    }
    return pool.map(o => {
        // Leave out the subject and every offer from its seller. Only an
        // independently available copy of the same or better quality is a substitute.
        const independent = new Set<string>();
        const alternatives = pool.filter(p => {
            if (p.limitedViews || p.id === o.id || p.seller === o.seller || independent.has(p.seller) ||
                CONDITION_ORDER.indexOf(p.band) > CONDITION_ORDER.indexOf(o.band) ||
                p.corners === null || p.edges === null || p.surface === null ||
                p.surface > (o.surface ?? 2) || p.corners > (o.corners ?? 2) || p.edges > (o.edges ?? 2) ||
                p.psa < o.psa - 1 || p.cgc < o.cgc - 1) return false;
            independent.add(p.seller);
            return true;
        }).slice(0, 3);
        const sale = sold.get(o.band) ?? null;
        const replacement = alternatives[0]?.total ?? null;
        // Sold item prices exclude shipping. The lower of a sold item target
        // and a replacement delivered total is a conservative all-in buying
        // limit, never an estimate of shipping on a completed transaction.
        const buyCeiling = !o.limitedViews && sale && replacement !== null ? Math.min(sale.median, replacement) : null;
        const cost = cents(o.total);
        const premium = replacement === null ? 0 : Math.max(0, cost - cents(replacement));
        // Keep the grade intact. A tentative NM reading from only two
        // views does not support paying the full NM premium.
        const priceBand = o.limitedViews && o.band === "NM" ? "LP" : o.band;
        // A 6% trial allowance approximates the two-step surface difference.
        // It changes ordering only, never the estimated market value.
        // Missing surfaces already carry a larger allowance in quality().
        const uncertainty = o.limitedViews && o.surface != null ? 1.06 : 1;
        const score = Math.round((cost * (100 + quality(o)) * uncertainty + premium * 100) / weights.get(priceBand)!);
        return { id: o.id, total: o.total, band: o.band, score, sold: sale, replacement, buyCeiling,
            alternatives: alternatives.map(p => p.id), psa: o.psa, cgc: o.cgc };
    }).sort((a, b) => a.score - b.score || a.total - b.total || b.psa - a.psa || b.cgc - a.cgc || textOrder(a.id, b.id))
        .slice(0, limit);
}
