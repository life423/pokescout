import { estimateValue } from "../value/estimate.ts";
import { titleCondition } from "../value/condition.ts";
import type { CheckedSale, SoldSale, ValueTarget } from "../../shared/market-value.ts";

// Past sales replayed as lookups: what a card was worth on the day one of its auctions ended, from the sales before
// that day only. closing-share.ts measures auctions with it, and scripts/auction-backtest.ts scores forecasts.

export type PastSale = SoldSale & { condition: string | null };

const LOT = /\b(?:lot|bundle|playset|binder|set of|\d+\s?x|x\s?\d+|\d+\s?cards)\b/i;
const ALTERED = /\b(?:proxy|replica|custom|fan[\s-]?art|orica|fake|altered|trimmed|signed|auto(?:graph(?:ed)?)?|sketch|remarque|reprint|metal|jumbo|oversized?)\b/i;
const LANGUAGE = /\b(?:japanese|japan|jpn|jp|korean|kor|chinese|german|french|italian|spanish|portuguese|thai|indonesian)\b/i;
const SLAB = /\b(?:psa|cgc|bgs|beckett|sgc|tag|ace)\s*(?:gem\s*mint\s*|mint\s*)?\d{1,2}(?:\.5)?\b|\bgraded\b|\bslab/i;
const dayBefore = (day: string) => new Date(Date.parse(day) - 86_400_000).toISOString().slice(0, 10);

/** The sales of a scope ("PSA-9", "raw") that can price it: USD, one copy each, no lots, proxies or foreign copies. */
export function cleanSeries(scope: string, sales: readonly SoldSale[]): PastSale[] {
    const graded = scope !== "raw", seen = new Set<string>();
    return sales.filter(sale => sale.currency === "USD" && sale.price > 0 && !LOT.test(sale.title) && !ALTERED.test(sale.title) && !LANGUAGE.test(sale.title)
        && (graded || (!sale.grader && !SLAB.test(sale.title))))
        .filter(sale => { const key = sale.itemId ?? `id:${sale.id}`; if (seen.has(key)) return false; seen.add(key); return true; })
        .map(sale => ({ ...sale, condition: graded ? null : titleCondition(sale.title) ?? "unknown" }));
}

/** The plain value a lookup on `endsOn` would have shown (sales before that day), optionally from only the newest `keep`. */
export function valueOn(scope: string, sales: readonly PastSale[], endsOn: string, condition: string | null, keep = Infinity) {
    const graded = scope !== "raw";
    const prior = sales.filter(sale => sale.soldOn < endsOn && (graded || sale.condition === condition)).sort((a, b) => b.soldOn.localeCompare(a.soldOn)).slice(0, keep);
    const checked = prior.map(sale => ({ ...sale, counted: true, reason: null, note: null, graph: true, weight: 0, conditionFrom: graded ? null : "title" })) as CheckedSale[];
    const [grader, grade] = scope.split("-");
    const target: ValueTarget = graded ? { kind: "graded", grader: grader as never, grade: grade!, qualifier: null } : { kind: "raw", condition: condition as never };
    const estimate = estimateValue(checked, target, dayBefore(endsOn));
    return { price: estimate.price, salesUsed: estimate.salesUsed, prior };
}
