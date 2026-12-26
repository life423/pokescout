// Display only: where the leading slab's price sits among recent sales, and what comes with buying it.
import type { SearchListing } from "../../../../shared/card-search.ts";
import type { RecentSales } from "../../../../shared/search-pipeline.ts";
import { money, type Copy } from "./cards-to-beat.ts";

export interface CopyTerms { url: string; shipping: number | null; feedback: number | null; feedbackScore: number | null; arrives?: SearchListing["arrives"]; returnDays?: number; /** The seller reports a mark on the plastic case. */ caseWarning?: string }
export const copyTerms = ({ url, shipping, seller, arrives, returnDays }: SearchListing, caseWarning?: string): CopyTerms | undefined =>
    /^https:\/\/www\.ebay\.com\/itm\/\d+$/.test(url) ? { url, shipping, feedback: seller?.feedbackPercentage ?? null, feedbackScore: seller?.feedbackScore ?? null, arrives, returnDays, ...(caseWarning && { caseWarning }) } : undefined;

/** Copies on the line at most, the leader first. */
const PINS = 3;
/** Pins closer than this, in percent of the line, would cover each other on a phone. */
const PIN_ROOM = 15;
/** A difference this small, as a share of the usual price, is no difference. */
const SAME = .02;

/** Where a price falls along the line, in percent, with room at both ends for a pin. */
export function salesScale(sales: Pick<RecentSales, "prices" | "usual">, copies: readonly Copy[]): (price: number) => number {
    const all = [...sales.prices, sales.usual, ...copies.slice(0, PINS).map(copy => copy.price)];
    const low = Math.min(...all), span = Math.max(...all) - low;
    return price => span ? 7 + (price - low) / span * 86 : 50;
}
/** The leader and the next copies that have room beside it. */
export function pinnedCopies(copies: readonly Copy[], scale: (price: number) => number): Copy[] {
    const pins: Copy[] = [];
    for (const copy of copies.slice(0, PINS)) if (pins.every(pin => Math.abs(scale(pin.price) - scale(copy.price)) >= PIN_ROOM)) pins.push(copy);
    return pins;
}
/** "$58 below" or "$35 above" the usual price. The copy's price includes shipping, so a saving is never overstated. */
export function againstUsual(price: number, usual: number): { amount: string | null } {
    const gap = price - usual;
    return { amount: Math.abs(gap) <= usual * SAME ? null : `${money(Math.abs(gap) < 20 ? Math.round(Math.abs(gap) * 100) / 100 : Math.round(Math.abs(gap)))} ${gap < 0 ? "below" : "above"}` };
}
const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
/** "Dec 29 to Jan 2", or null once the last day has passed. */
export function arrivalText(arrives: SearchListing["arrives"], now: Date): string | null {
    if (!arrives || arrives.to < now.toISOString().slice(0, 10)) return null;
    const to = day.format(new Date(arrives.to));
    return arrives.from ? `${day.format(new Date(arrives.from))} to ${to}` : `By ${to}`;
}
