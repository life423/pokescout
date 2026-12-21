import { acquisitionCost, cents, MONEY_CONFIG, type BuyingConfig } from "../money.ts";

/** Margin choices shown on the Snipe it sheet. */
export const SNIPE_MARGINS = [0.05, 0.1, 0.2] as const;
export const DEFAULT_SNIPE_MARGIN = 0.1;

/**
 * The highest item bid whose delivered cost (bid + shipping, taxed) stays at or under the card's
 * value less the chosen margin. Whole cents, rounded down; null when no positive bid fits.
 */
export function suggestMaxBid({ value, shipping, margin = DEFAULT_SNIPE_MARGIN, buying = MONEY_CONFIG.buying }: {
    value: number; shipping: number; margin?: number; buying?: BuyingConfig;
}): number | null {
    if (!(value > 0) || !(shipping >= 0) || !(margin >= 0 && margin < 1)) return null;
    const budget = cents(value * (1 - margin));
    let bid = Math.floor(budget / (1 + buying.salesTaxRate)) - cents(shipping);
    // The tax rounds to the half cent, so step down until the delivered cost really fits.
    while (bid > 0 && cents(acquisitionCost(bid / 100, shipping, buying)) > budget) bid--;
    return bid > 0 ? bid / 100 : null;
}

/** Where a max bid's delivered cost sits against the value: negative = under value. */
export function deliveredVsValue({ maxBid, shipping, value, buying = MONEY_CONFIG.buying }: {
    maxBid: number; shipping: number; value: number; buying?: BuyingConfig;
}): number | null {
    if (!(value > 0) || !(maxBid > 0) || !(shipping >= 0)) return null;
    return acquisitionCost(maxBid, shipping, buying) / value - 1;
}
