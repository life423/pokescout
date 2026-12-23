import type { CheckedSale } from "../../../shared/market-value.ts";
import { daysBetween, priceOn } from "../../../shared/sale-price.ts";

// The one-line readings above the Value chart: how auctions compare with Buy It Now, and how often the card sells.

/** With fewer sales of a kind than this, its price misses the next sale far more often, so no line is drawn. */
export const TYPE_LINE_SALES = 5;
/** Counted sales by how they sold. An accepted offer was a Buy It Now listing; a sale of unknown kind is in neither. */
export const salesByType = (counted: CheckedSale[]) => ({ auction: counted.filter(sale => sale.saleType === "auction"), fixed: counted.filter(sale => sale.saleType && sale.saleType !== "auction") });
export const dollars = (value: number) => value < 10 ? `$${value.toFixed(2)}` : `$${Math.round(value).toLocaleString("en-US")}`;
/** What the auction and Buy It Now lines say, in one sentence. */
export function typeSentence(counted: CheckedSale[], today: string): string {
    const { auction, fixed } = salesByType(counted);
    const short = ([[auction, "auction"], [fixed, "Buy It Now"]] as const).filter(([sales]) => sales.length < TYPE_LINE_SALES)
        .map(([{ length }, kind], index, all) => length ? `${index && all[0]![0].length ? "" : "only "}${length} ${kind} ${length === 1 ? "sale" : "sales"}` : `no ${kind} sales`).join(" and ");
    if (short) return `${short[0]!.toUpperCase()}${short.slice(1)} so far. A line needs ${TYPE_LINE_SALES}.`;
    const low = priceOn(auction, today)!.price, high = priceOn(fixed, today)!.price, gap = Math.abs(high - low);
    return gap < high * 0.03 ? "Auctions and Buy It Now sell for about the same."
        : `Auctions sell for about ${dollars(gap)} ${low < high ? "less" : "more"} than Buy It Now.`;
}
/** "Sells about twice a week. Last sold yesterday." from the sales over a stretch of days. */
export function paceSentence(days: { date: string; sales: number }[], since: string, today: string, dayLabel: (date: string) => string): string {
    const seen = days.filter(day => day.sales > 0 && day.date >= since && day.date <= today), sales = seen.reduce((sum, day) => sum + day.sales, 0);
    const last = seen.map(day => day.date).sort().at(-1);
    if (!last) return "";
    const span = Math.max(1, daysBetween(since, today)), ago = daysBetween(last, today);
    const times = (rate: number) => { const whole = Math.round(rate); return whole <= 1 ? "once" : whole === 2 ? "twice" : `${whole.toLocaleString("en-US")} times`; };
    const pace = sales < 3 ? `Sold ${times(sales)} in ${span} days` : sales / span >= 1.5 ? `Sells about ${times(sales / span)} a day`
        : sales / span * 7 >= 0.8 ? `Sells about ${times(sales / span * 7)} a week` : `Sells about ${times(sales / span * 30)} a month`;
    return `${pace}. Last sold ${ago === 0 ? "today" : ago === 1 ? "yesterday" : dayLabel(last)}.`;
}
