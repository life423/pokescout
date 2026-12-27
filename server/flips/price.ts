import type { ResaleEstimate } from "../../shared/calculators/flip.ts";
import type { CardPrinting, CardValue } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { coveredDays } from "../auctions/result-evidence.ts";
import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { daysBetween } from "../../shared/sale-price.ts";
import { valueCard, ValueInputError } from "../value/service.ts";
import type { FlipKind } from "./match.ts";
import { estimateFacts } from "../value/flow-quote.ts";
import { FLIP_CONDITIONS } from "../../shared/flips.ts";

// What a card resells for: the app's own value, one estimate per condition (or the slab's).
// How fast it sells comes from the sales in that same condition, plus a share of those whose titles give none, over
// the days they really cover: a busy card's saved sales are its newest 120, which can be a few weeks rather than 180 days.

/** Fewer sales than this say too little about what a card resells for. */
export const MIN_SALES = 3;
/** With fewer sales in a stated condition than this, their mix says too little about the sales that state none. */
export const MIX_ENOUGH = 10;
/** A sale further under a condition's price than this was probably in worse shape. */
const LIKELY_FROM = 0.75;

export type ResaleKey = ConditionCode | "slab";
export type ResalePrices = Partial<Record<ResaleKey, ResaleEstimate>>;
/** The prices, and the card's photo once it's known to show this edition. */
export interface ResaleResult { prices: ResalePrices; image: string | null }

// More may return a different condition later. Retain just the projected
// evidence with cached prices, never a CardValue full of listings and photos.
export const resaleEvidence = new WeakMap<ResalePrices, Map<ResaleKey, ReturnType<typeof estimateFacts>>>();

/** How many of the sales that give no condition were probably in this one. They're split the way the card's stated sales are,
 * leaving out those too cheap to be in this condition, and rounded down: a wait that's too short makes a bad flip look good. */
function likelySales(sales: CardValue["sales"], condition: ConditionCode, price: number): number {
    const silent = sales.filter(sale => sale.condition === "unknown" && sale.price >= price * LIKELY_FROM).length, stated = sales.filter(sale => sale.condition !== "unknown");
    return stated.length < MIX_ENOUGH ? 0 : Math.floor(silent * stated.filter(sale => sale.condition === condition).length / stated.length);
}

export function resalePrices(value: CardValue, today: string): ResalePrices {
    const estimate = (price: number, windowDays: number, sales: number): ResaleEstimate => ({ cents: Math.round(price * 100), source: "pokescout", sales, windowDays });
    const pace = (windowDays: number | null) => coveredDays(value, windowDays ?? 180) ?? windowDays ?? 180;
    const { target } = value;
    if (target.kind === "graded") {
        const { price, salesUsed, windowDays } = value.estimate;
        return price === null || salesUsed < MIN_SALES ? {} : { slab: estimate(price, pace(windowDays), salesUsed) };
    }
    const prices: ResalePrices = {};
    for (const { condition, price, windowDays } of value.conditions) {
        if (condition === "any" || price === null) continue;
        const recent = value.sales.filter(sale => sale.graph && daysBetween(sale.soldOn, today) <= (windowDays ?? 180));
        const sales = recent.filter(sale => sale.condition === condition).length, likely = likelySales(recent, condition, price);
        if (sales >= MIN_SALES) prices[condition] = { ...estimate(price, pace(windowDays), sales), ...(likely > 0 && { likelySales: likely }) };
    }
    return prices;
}

/** Its own `get` leaves out the JustTCG second opinion, and no AI is spent on
 * which edition a catalog photo shows: the search's AI budget goes to the copies' own photos. */
export async function flipPrices(printing: CardPrinting, target: FlipKind, signal?: AbortSignal, value: typeof valueCard = (request, stop) => valueCard(request, stop, { get: pkmnPricesGet, label: async () => null, log: async () => {} })): Promise<ResaleResult> {
    try {
        const result = await value({ catalogId: printing.catalogId, finish: printing.finish, firstEdition: printing.edition === "first-edition",
            target: target.kind === "raw" ? { kind: "raw", condition: "NM" } : target }, signal);
        const prices = resalePrices(result, new Date().toISOString().slice(0, 10));
        setImmediate(() => {
            try {
                const keys: readonly ResaleKey[] = target.kind === "graded" ? ["slab"] : FLIP_CONDITIONS;
                resaleEvidence.set(prices, new Map(keys.map(key => [key, estimateFacts(result, key === "slab" ? null : key)])));
            } catch { /* Missing evidence must not change a resale. */ }
        });
        return { prices, image: result.printing.image };
    } catch (error) {
        if (error instanceof ValueInputError) return { prices: {}, image: null };
        throw error;
    }
}
