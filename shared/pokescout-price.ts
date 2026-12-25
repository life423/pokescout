import type { CheckedSale, NearbyPrice, PokescoutPrice, ValueTarget } from "./market-value.ts";
import { daysBetween, priceOn } from "./sale-price.ts";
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
 * when none has. `salesOf` gives a condition's own counted sales. */
export function nearbyPrice(condition: ConditionCode, salesOf: (condition: ConditionCode) => readonly CheckedSale[], day: string, modern = false): NearbyPrice | null {
    const step = modern ? MODERN_STEP : CONDITION_STEP;
    const place = CONDITION_CODES.indexOf(condition), away = (code: ConditionCode) => Math.abs(CONDITION_CODES.indexOf(code) - place);
    const within = (days: number) => CONDITION_CODES.filter(code => code !== condition)
        // Two as near as each other: the more worn one first.
        .sort((a, b) => away(a) - away(b) || CONDITION_CODES.indexOf(b) - CONDITION_CODES.indexOf(a))
        .flatMap(code => {
            const recent = salesOf(code).filter(sale => sale.soldOn <= day && daysBetween(sale.soldOn, day) <= days);
            const price = recent.length >= NEARBY_SALES ? pokescoutPrice({ kind: "raw", condition: code }, recent, day, null) : null;
            return price ? [{ condition: code, sales: price.salesUsed, lastSale: price.lastSale!, price: price.price * step[condition] / step[code] }] : [];
        }).slice(0, 2);
    const recent = within(NEARBY_DAYS), found = recent.length ? recent : within(Infinity);
    if (!found.length) return null;
    return { lastSale: found.map(item => item.lastSale).sort().at(-1)!, price: Math.exp(found.reduce((sum, item) => sum + Math.log(item.price), 0) / found.length), from: found.map(({ condition: code, sales }) => ({ condition: code, sales })) };
}

/** Counted sales by how they sold. An accepted offer was a Buy It Now listing; a sale of unknown kind is in neither. */
export const salesByType = (counted: readonly CheckedSale[]) => ({
    auction: counted.filter(sale => sale.saleType === "auction"),
    fixed: counted.filter(sale => sale.saleType && sale.saleType !== "auction"),
});
const cents = (value: number) => Math.round(value * 100) / 100;

/** The price on a day, from that day's market price (or what the nearby conditions say) and the counted sales up
 * to it. Null when there is nothing, and for "any condition": a worn and a clean copy have no price in common. */
export function pokescoutPrice(target: ValueTarget, counted: readonly CheckedSale[], day: string, market: number | null, nearby: NearbyPrice | null = null): PokescoutPrice | null {
    if (target.kind === "raw" && target.condition === "any") return null;
    const known = counted.filter(sale => sale.soldOn <= day), { auction, fixed } = salesByType(known);
    const fresh = target.kind === "raw" || fixed.filter(sale => daysBetween(sale.soldOn, day) <= STALE_DAYS).length >= FRESH_SLAB_SALES;
    const own = fixed.length >= KIND_SALES && fresh ? fixed : known, sold = priceOn(own, day);
    const quoted = target.kind === "raw" && market !== null && Number.isFinite(market) && market > 0 ? market * MARKET_LEVEL[target.condition as ConditionCode] : null;
    const listed = quoted !== null && sold && sold.count >= KIND_SALES && Math.max(quoted / sold.price, sold.price / quoted) > SALES_WRONG ? null : quoted;
    const beside = target.kind === "raw" && nearby && (listed === null || daysBetween(nearby.lastSale, day) <= NEARBY_DAYS && Math.max(listed / nearby.price, nearby.price / listed) > NEARBY_WRONG) ? nearby : null;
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
 * of order, the one with more sales stands and the other moves to it; with as many, the better condition's stands. On past
 * sales this brought the prices it moved closer to what copies sold for. */
export function pokescoutPriceInOrder(condition: ConditionCode, salesOf: (condition: ConditionCode) => readonly CheckedSale[], day: string, marketOf: (condition: ConditionCode) => number | null, modern = false): PokescoutPrice | null {
    const all = CONDITION_CODES.flatMap((code, place) => {
        const sales = salesOf(code), price = pokescoutPrice({ kind: "raw", condition: code }, sales, day, marketOf(code), nearbyPrice(code, salesOf, day, modern));
        return price ? [{ code, place, price, sales: sales.length }] : [];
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
