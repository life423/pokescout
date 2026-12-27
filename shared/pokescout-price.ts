import type { CheckedSale, DailyPrice, NearbyPrice, PokescoutPrice, ValueTarget } from "./market-value.ts";
import { daysBetween, pickSales, priceOn } from "./sale-price.ts";
import { CONDITION_CODES, type ConditionCode } from "./photo-grade.ts";

// Pokescout's own price for one condition or grade: what a copy sells for with Buy It Now. The server uses it for the
// price, and the page for the chart's violet line, so the line always ends on the price shown above it.
//  1. The middle eBay sale, newer ones counting more (sale-price.ts). Auctions close well under Buy It Now, so with
//     enough Buy It Now sales they alone set it; with fewer, every counted sale does. A slab's auctions close within a
//     tenth of Buy It Now, so there they count too once Buy It Now sales are old: a falling price shows in them first.
//  2. A raw card's TCGplayer-side market price counts as one more sale. It matters with one or two sales and fades with more.
//  3. When a raw condition has no market price, or one far from what the conditions beside it sell for, those conditions'
//     sales stand in for it. On past sales that priced nearly every condition that had no price before, typically
//     missing by a fifth to a quarter, and it left the accuracy of the other prices as it was.
// Sales of another condition are never counted as this one's, and a graded card rests on its own grade's sales alone.

/** With fewer sales of a kind than this, that kind has no price of its own. */
export const KIND_SALES = 5;
/** A slab's Buy It Now sales set its price alone only while this many of them sold in the last `STALE_DAYS`. Of 35 past prices
 * this changed on slabs, 31 came closer to the next sale; raw cards, whose auctions close far lower, did no better. */
const FRESH_SLAB_SALES = 3;
/** Fewer sales than this and the price says "Estimated". */
export const ESTIMATED_BELOW = { raw: 10, graded: 5 } as const;
/** So does a price whose newest sale is older than this. */
export const STALE_DAYS = 30;
/** How the market price of each condition compares with what copies in it sell for on eBay, measured on past sales. */
const MARKET_LEVEL: Record<ConditionCode, number> = { NM: 0.98, LP: 0.91, MP: 1.03, HP: 1.03, DMG: 1.03 };

/** What a copy in each condition sells for as a share of a Near Mint one, measured on past sales. */
export const CONDITION_STEP: Record<ConditionCode, number> = { NM: 1, LP: 0.68, MP: 0.52, HP: 0.38, DMG: 0.29 };
/** The same for modern cards, which lose less to wear: measured on 14 of them, each checked against the other 13. */
const MODERN_STEP: Record<ConditionCode, number> = { NM: 1, LP: 0.82, MP: 0.66, HP: 0.6, DMG: 0.58 };
/** A condition says something about the ones beside it once this many of its copies sold in this many days. With none that
 * recent, the older sales its own price rests on speak too, but only where there is no market price. */
const NEARBY_SALES = 3, NEARBY_DAYS = 60;
/** A market price more than this many times off what the nearby conditions say is a wrong listing, not a price. */
const NEARBY_WRONG = 2.5;
/** So is one more than this many times off what enough copies of the condition itself sold for. */
const SALES_WRONG = 3;

/** What a condition should sell for, from the eBay sales of the one or two nearest conditions that have enough. Null
 * when none has. `salesOf` gives a condition's own sales (salesToPrice). */
export function nearbyPrice(condition: ConditionCode, salesOf: (condition: ConditionCode) => readonly CheckedSale[], day: string, modern = false): NearbyPrice | null {
    const step = modern ? MODERN_STEP : CONDITION_STEP;
    const place = CONDITION_CODES.indexOf(condition), away = (code: ConditionCode) => Math.abs(CONDITION_CODES.indexOf(code) - place);
    const within = (days: number) => CONDITION_CODES.filter(code => code !== condition)
        // Two as near as each other: the more worn one first.
        .sort((a, b) => away(a) - away(b) || CONDITION_CODES.indexOf(b) - CONDITION_CODES.indexOf(a))
        .flatMap(code => {
            // Priced as that condition's own price is, from all its sales: the recent ones only say whether it still sells.
            const sales = salesOf(code), recent = pickSales(sales.filter(sale => sale.soldOn <= day), day).used.filter(sale => daysBetween(sale.soldOn, day) <= days);
            const price = recent.length >= NEARBY_SALES ? pokescoutPrice({ kind: "raw", condition: code }, sales, day, null) : null;
            return price ? [{ condition: code, sales: price.salesUsed, lastSale: price.lastSale!, price: price.price * step[condition] / step[code] }] : [];
        }).slice(0, 2);
    const recent = within(NEARBY_DAYS), found = recent.length ? recent : within(Infinity);
    if (!found.length) return null;
    return { lastSale: found.map(item => item.lastSale).sort().at(-1)!, price: Math.exp(found.reduce((sum, item) => sum + Math.log(item.price), 0) / found.length), from: found.map(({ condition: code, sales }) => ({ condition: code, sales })) };
}

/** What the same conditions' sales said on each earlier day, from the first day they all had a price: a nearby price's past on
 * the chart. The missing condition's own market history can't stand in for it, because that is the price found missing or wrong. */
export function nearbyDays(condition: ConditionCode, salesOf: (condition: ConditionCode) => readonly CheckedSale[], { from }: NearbyPrice, today: string, modern = false): DailyPrice[] {
    const step = modern ? MODERN_STEP : CONDITION_STEP, conditions = from.map(({ condition: code }) => ({ code, sales: salesOf(code) }));
    const first = conditions.map(({ sales }) => sales.map(sale => sale.soldOn).sort()[0] ?? today).sort().at(-1)!;
    const line: DailyPrice[] = [];
    for (let time = Date.parse(first); time < Date.parse(today); time += 86_400_000) {
        const date = new Date(time).toISOString().slice(0, 10);
        const prices = conditions.map(({ code, sales }) => (pokescoutPrice({ kind: "raw", condition: code }, sales, date, null)?.price ?? 0) * step[condition] / step[code]);
        if (prices.every(price => price > 0)) line.push({ date, price: Math.exp(prices.reduce((sum, price) => sum + Math.log(price), 0) / prices.length) });
    }
    return line;
}

/** Counted sales by how they sold. An accepted offer was a Buy It Now listing; a sale of unknown kind is in neither. */
export const salesByType = (counted: readonly CheckedSale[]) => ({
    auction: counted.filter(sale => sale.saleType === "auction"),
    fixed: counted.filter(sale => sale.saleType && sale.saleType !== "auction"),
});
const cents = (value: number) => Math.round(value * 100) / 100;

/** The sales a price on a day rests on: Buy It Now alone when there are enough, else every kind. Each is picked by itself, so
 * a run of cheap auctions can't push a Buy It Now sale out. `held` are the ones too far from the rest. */
export function salesBehind(target: ValueTarget, sales: readonly CheckedSale[], day: string): { used: CheckedSale[]; days: number; held: ReadonlySet<CheckedSale> } {
    const known = sales.filter(sale => sale.soldOn <= day), fixed = pickSales(salesByType(known).fixed, day);
    const fresh = target.kind === "raw" || fixed.used.filter(sale => daysBetween(sale.soldOn, day) <= STALE_DAYS).length >= FRESH_SLAB_SALES;
    const pick = fixed.used.length >= KIND_SALES && fresh ? fixed : pickSales(known, day);
    return { used: pick.used, days: pick.days, held: new Set(pick.held.keys()) };
}

/** The price on a day, from that day's market price (or what the nearby conditions say) and the sales up
 * to it (salesToPrice). Null when there is nothing, and for "any condition": a worn and a clean copy have no price in common. */
export function pokescoutPrice(target: ValueTarget, sales: readonly CheckedSale[], day: string, market: number | null, nearby: NearbyPrice | null = null): PokescoutPrice | null {
    if (target.kind === "raw" && target.condition === "any") return null;
    return valueChartPrice(target, sales, day, market, nearby);
}

/** Only Value can show a mixed-condition estimate. Its market input is already weighted
 * by the sales mix, so no single condition's adjustment applies. */
export function valueChartPrice(target: ValueTarget, sales: readonly CheckedSale[], day: string, market: number | null, nearby: NearbyPrice | null = null): PokescoutPrice | null {
    const own = salesBehind(target, sales, day).used, sold = priceOn(own, day);
    const kinds = salesByType(sales.filter(sale => sale.soldOn <= day)), auction = pickSales(kinds.auction, day).used, fixed = pickSales(kinds.fixed, day).used;
    const quoted = target.kind === "raw" && market !== null && Number.isFinite(market) && market > 0 ? market * (target.condition === "any" ? 1 : MARKET_LEVEL[target.condition]) : null;
    const far = (from: { price: number } | null) => quoted !== null && from !== null && Math.max(quoted / from.price, from.price / quoted) > SALES_WRONG;
    // Cheap auctions alone can't show it's wrong: where auctions count too, the few Buy It Now sales have to disagree as well.
    const listed = sold && sold.count >= KIND_SALES && far(sold) && !(fixed.length >= 2 && !far(priceOn(fixed, day))) ? null : quoted;
    // A market price refused because enough copies sold for something else needs no stand-in: those sales are the price.
    const refused = quoted !== null && listed === null;
    const beside = target.kind === "raw" && nearby && !refused && (listed === null || daysBetween(nearby.lastSale, day) <= NEARBY_DAYS && Math.max(listed / nearby.price, nearby.price / listed) > NEARBY_WRONG) ? nearby : null;
    const level = beside ? beside.price : listed;
    if (!sold && level === null) return null;
    const count = sold?.count ?? 0;
    const price = !sold ? level! : level === null ? sold.price : Math.exp((count * Math.log(sold.price) + Math.log(level)) / (count + 1));
    const lastSale = own.map(sale => sale.soldOn).sort().at(-1) ?? null;
    const basis = !sold ? beside ? "nearby" as const : "market" as const : own.every(sale => sale.saleType && sale.saleType !== "auction") ? "buy-it-now" as const : "all-sales" as const;
    const atAuction = auction.length >= KIND_SALES ? priceOn(auction, day) : null;
    return { price: cents(price), basis, salesUsed: count, lastSale,
        estimated: basis !== "buy-it-now" || count < ESTIMATED_BELOW[target.kind] || daysBetween(lastSale!, day) > STALE_DAYS,
        auction: atAuction && { price: atAuction.price, sales: atAuction.count }, market: listed === null || beside ? null : market, ...(beside && { nearby: beside }) };
}

/** One condition's price, kept in order with the rest: a worn copy never costs more than a better one. Where two are out
 * of order, the one resting on more sales stands and the other moves to it; with as many, the better condition's stands. On past
 * sales this brought the prices it moved closer to what copies sold for. */
export function pokescoutPriceInOrder(condition: ConditionCode, salesOf: (condition: ConditionCode) => readonly CheckedSale[], day: string, marketOf: (condition: ConditionCode) => number | null, modern = false): PokescoutPrice | null {
    const all = CONDITION_CODES.flatMap((code, place) => {
        const sales = salesOf(code), price = pokescoutPrice({ kind: "raw", condition: code }, sales, day, marketOf(code), nearbyPrice(code, salesOf, day, modern));
        return price ? [{ code, place, price, sales: price.salesUsed }] : [];
    });
    const settled: { place: number; price: number }[] = [];
    for (const { code, place, price } of all.sort((a, b) => b.sales - a.sales || a.place - b.place)) {
        const most = Math.min(...settled.filter(other => other.place < place).map(other => other.price));
        const least = Math.max(...settled.filter(other => other.place > place).map(other => other.price));
        const kept = Math.max(Math.min(price.price, most), least);
        if (code === condition) return kept === price.price ? price : { ...price, price: kept, alone: price.price };
        settled.push({ place, price: kept });
    }
    return null;
}
