import type { CardValue, CheckedSale } from "../../../../shared/market-value.ts";
import { centralDay } from "../../central-day.ts";
import { daysBetween, pickSales, priceOn } from "../../../../shared/sale-price.ts";
import { KIND_SALES, salesByType } from "../../../../shared/pokescout-price.ts";

// The one-line readings on the Value page: what the eBay price rests on, how auctions compare with Buy It Now, and how often the card sells.

export const dollars = (value: number) => value < 10 ? `$${value.toFixed(2)}` : `$${Math.round(value).toLocaleString("en-US")}`;
/** A price on the chart's scale, short but exact: evenly spaced steps such as $1,750 and $2,250 must read that way. */
export const axisMoney = (value: number) => value >= 1000 ? `$${(value / 1000).toLocaleString("en-US", { maximumFractionDigits: 2 })}k`
    : `$${value.toFixed(Number.isInteger(value) ? 0 : 2)}`;
/** What the auction and Buy It Now lines say, in one sentence. Empty with too few sales of either kind: those are dots, which dotSentence explains. */
export function typeSentence(sales: CheckedSale[], today: string): string {
    const kinds = salesByType(sales), auction = pickSales(kinds.auction, today).used, fixed = pickSales(kinds.fixed, today).used;
    if (auction.length < KIND_SALES || fixed.length < KIND_SALES) return "";
    const low = priceOn(auction, today)!.price, high = priceOn(fixed, today)!.price, gap = Math.abs(high - low);
    return gap < high * 0.03 ? "Auctions and Buy It Now sell for about the same."
        : `Auctions sell for about ${dollars(gap)} ${low < high ? "less" : "more"} than Buy It Now.`;
}
/** What the dots are, and which kind has no sales to show. `dots` counts those on the chart; a kind drawn as a line is null. */
export function dotSentence(dots: { auction: number | null; fixed: number | null }, range: string): string {
    const kinds = [[dots.auction, "auction"], [dots.fixed, "Buy It Now"]] as const;
    const drawn = kinds.filter(([count]) => count).map(([, kind]) => kind), missing = kinds.filter(([count]) => count === 0).map(([, kind]) => kind);
    return [drawn.length && `Each dot is one ${drawn.join(" or ")} sale.`, missing.length && `No ${missing.join(" or ")} sales in the last ${range}.`].filter(Boolean).join(" ");
}
/** Sales on this many different days say when a card started selling. */
const STARTED_DAYS = 5;
/** "Sells about twice a week. Last sold yesterday." from the sales over a stretch of days. */
export function paceSentence(days: { date: string; sales: number }[], since: string, today: string, dayLabel: (date: string) => string): string {
    const seen = days.filter(day => day.sales > 0 && day.date >= since && day.date <= today), sales = seen.reduce((sum, day) => sum + day.sales, 0);
    const last = seen.map(day => day.date).sort().at(-1);
    if (!last) return "";
    // A new card's sales all sit in the last part of the stretch, so its pace is counted from the first one, not from months before it was sold.
    const first = seen.map(day => day.date).sort()[0]!, stretch = daysBetween(since, today);
    const started = seen.length >= STARTED_DAYS && daysBetween(first, today) * 2 < stretch;
    const span = Math.max(1, started ? daysBetween(first, today) : stretch), ago = daysBetween(last, today);
    const times = (rate: number) => { const whole = Math.round(rate); return whole <= 1 ? "once" : whole === 2 ? "twice" : `${whole.toLocaleString("en-US")} times`; };
    const pace = sales < 3 ? `Sold ${times(sales)} in ${span} days` : sales / span >= 1.5 ? `Sells about ${times(sales / span)} a day`
        : sales / span * 7 >= 0.8 ? `Sells about ${times(sales / span * 7)} a week` : `Sells about ${times(sales / span * 30)} a month`;
    return `${pace}. Last sold ${ago === 0 ? "today" : ago === 1 ? "yesterday" : dayLabel(last)}.`;
}
/** Once the newest sale is older than this, its date says more than how far back we looked. */
const OLD_AFTER_DAYS = 30;
// A lookup's maximum window can be months longer than the actual sale history in the saved sample.
export function saleSample(value: Pick<CardValue, "estimate" | "salesCoverage" | "sales" | "checkedAt">): string {
    const { salesUsed, windowDays } = value.estimate;
    const count = salesUsed.toLocaleString("en-US") + (salesUsed === 1 ? " sale" : " sales");
    const dates = value.sales.filter(sale => sale.counted).map(sale => sale.soldOn).sort();
    const first = dates[0], last = dates.at(-1), today = centralDay(value.checkedAt);
    if (value.salesCoverage?.complete !== false) {
        if (last && daysBetween(last, today) > OLD_AFTER_DAYS) return count + " · newest " + new Intl.DateTimeFormat("en-US", {
            month: "short", day: "numeric", year: last.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric", timeZone: "UTC",
        }).format(new Date(last));
        return windowDays ? count + " · last " + windowDays + " days" : count;
    }
    if (!first || !last) return count + " · limited sample";
    const period = new Intl.DateTimeFormat("en-US", {
        month: "short", day: "numeric", year: first.slice(0, 4) === today.slice(0, 4) ? undefined : "numeric", timeZone: "UTC",
    }).formatRange(new Date(first), new Date(last));
    return count + " · " + period + " · limited sample";
}
