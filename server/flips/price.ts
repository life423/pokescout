import type { ResaleEstimate } from "../../shared/calculators/flip.ts";
import type { CardPrinting, CardValue } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { coveredDays } from "../auctions/result-evidence.ts";
import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { daysBetween } from "../../shared/sale-price.ts";
import { valueCard, ValueInputError } from "../value/service.ts";
import type { FlipKind } from "./match.ts";

// What a card resells for: the app's own value, one estimate per condition (or the slab's).
// The number of sales is only those in that same condition, because it sets how fast a copy sells, over the
// days they really cover: a busy card's saved sales are its newest 120, which can be a few weeks rather than 180 days.

/** Fewer sales than this say too little about what a card resells for. */
export const MIN_SALES = 3;

export type ResaleKey = ConditionCode | "slab";
export type ResalePrices = Partial<Record<ResaleKey, ResaleEstimate>>;
/** The prices, and the card's photo once it's known to show this edition. */
export interface ResaleResult { prices: ResalePrices; image: string | null }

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
        const days = windowDays ?? 180;
        const sales = value.sales.filter(sale => sale.graph && sale.condition === condition && daysBetween(sale.soldOn, today) <= days).length;
        if (sales >= MIN_SALES) prices[condition] = estimate(price, pace(windowDays), sales);
    }
    return prices;
}

/** Its own `get` leaves out the JustTCG second opinion, and no AI is spent on
 * which edition a catalog photo shows: the search's AI budget goes to the copies' own photos. */
export async function flipPrices(printing: CardPrinting, target: FlipKind, signal?: AbortSignal, value: typeof valueCard = (request, stop) => valueCard(request, stop, { get: pkmnPricesGet, label: async () => null, log: async () => {} })): Promise<ResaleResult> {
    try {
        const result = await value({ catalogId: printing.catalogId, finish: printing.finish, firstEdition: printing.edition === "first-edition",
            target: target.kind === "raw" ? { kind: "raw", condition: "NM" } : target }, signal);
        return { prices: resalePrices(result, new Date().toISOString().slice(0, 10)), image: result.printing.image };
    } catch (error) {
        if (error instanceof ValueInputError) return { prices: {}, image: null };
        throw error;
    }
}
