import { normalizeCardNumber } from "../../shared/card-number.ts";
import { typedSlab } from "../../shared/card-search.ts";
import type { FlipListing } from "../../shared/calculators/market.ts";
import type { CardPrinting, SoldSale, ValueTarget } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { sellerSetName, setKey } from "../../shared/sets.ts";
import { canonicalCatalogName } from "../identity/catalog-name.ts";
import { excludedTitle, wrongForm } from "../search/card-search.ts";
import { checkSales, namesNumber } from "../value/clean.ts";
import { namesCard } from "../value/printing.ts";

// Which exact card and condition each listing is, from its title alone. The rules that decide
// whether a sale may price a card also decide whether a copy may be bought as that card, plus
// stricter ones: a wrong match here costs money, so a title that leaves a doubt is left out.

export interface FlipItem {
    itemId: string;
    title?: string;
    price?: { value?: string; currency?: string };
    buyingOptions?: string[];
    itemGroupType?: string;
    itemEndDate?: string;
    seller?: { feedbackPercentage?: string };
}
/** One printing of a card with the catalog's price per condition, in dollars. */
export interface FlipPrinting { printing: CardPrinting; guide: Partial<Record<ConditionCode, number>> }
/** What a search is for: raw copies in the condition each title states, or one exact slab. */
export type FlipKind = { kind: "raw" } | Extract<ValueTarget, { kind: "graded" }>;
export interface MatchedListing { printing: CardPrinting; condition: ConditionCode | null; listing: FlipListing }

/** Damaged copies are never offered: titles say too little about how bad the damage is. */
export const FLIP_CONDITIONS = ["NM", "LP", "MP", "HP"] as const satisfies readonly ConditionCode[];
const MIN_FEEDBACK = 95;
// Later prints that carry the original card's name and number.
const REPRINT = /\b(?:celebrations?|classic collection|anniversary|25th|world championships?|championship deck)\b/i;

const words = (text: string) => ` ${canonicalCatalogName(text)} `;
function namesSet(title: string, set: string): boolean {
    const key = setKey(sellerSetName(set));
    if (!key || !setKey(title).includes(key)) return false;
    return key !== "base set" || !/\bbase set (?:2|ii)\b/.test(setKey(title));
}
/** The number as a fraction, the set with the number, or a number only this set could use (SWSH101). */
function namesPrinting(title: string, { number, set }: CardPrinting): boolean {
    if (!namesNumber(title, number)) return false;
    const own = normalizeCardNumber(number);
    const fraction = (title.match(/\b[a-z]*\d+[a-z]*\s*\/\s*[a-z]*\d+[a-z]*\b/ig) ?? []).some(value => namesNumber(value, number));
    return fraction && own?.total !== null || namesSet(title, set) || Boolean(own?.numberPrefix && own.total === null && own.numberPrefix.length > 1);
}
function finishFits(title: string, finish: CardPrinting["finish"]): boolean {
    const reverse = /\brev(?:erse)?\b/i.test(title), plain = /\bnon[\s-]?(?:holo|foil)/i.test(title);
    if (finish === "reverse-holo") return reverse;
    if (reverse) return false;
    return finish === "holo" ? !plain : plain || !/\bholo/i.test(title);
}
function fits(title: string, printing: CardPrinting): boolean {
    const name = canonicalCatalogName(printing.name);
    if (!namesCard(words(title), name) || wrongForm(title, name) || !namesPrinting(title, printing) || !finishFits(title, printing.finish)) return false;
    return !REPRINT.test(title) || REPRINT.test(printing.set);
}
/** A listing in the shape the sale checks read. */
function asSale(item: FlipItem, id: number, day: string): SoldSale {
    const slab = typedSlab(item.title!);
    // "Lv.X 143/147" reads as "x 143", a lot of 143 cards.
    return { id, title: item.title!.replace(/\blv\.?[\s-]*x\b/ig, "LVX"), price: Number(item.price!.value), currency: "USD", soldOn: day, saleType: "fixed_price", grader: slab?.grader ?? null, grade: slab?.grade ?? null,
        qualifier: null, variant: null, attribution: "unknown", sellerCountry: "US", url: null, itemId: item.itemId };
}
function forSale(item: FlipItem, now: number): boolean {
    const price = Number(item.price?.value), feedback = Number.parseFloat(item.seller?.feedbackPercentage ?? "");
    return /^v1\|\d{9,15}\|0$/.test(item.itemId) && Boolean(item.title) && !item.itemGroupType && !excludedTitle(item.title!) &&
        item.price?.currency === "USD" && Number.isFinite(price) && price > 0 &&
        Boolean(item.buyingOptions?.includes("FIXED_PRICE")) && !item.buyingOptions!.includes("AUCTION") &&
        !(item.itemEndDate && Date.parse(item.itemEndDate) <= now) && !(feedback < MIN_FEEDBACK);
}

/** Each copy's printing and condition. A title that fits two printings counts as the cheaper one. */
export function matchListings<T extends FlipItem>(items: readonly T[], printings: readonly FlipPrinting[], target: FlipKind, now: Date, quoteShipping: (item: T) => number | null): MatchedListing[] {
    const live = items.filter(item => forSale(item, now.getTime())), day = now.toISOString().slice(0, 10);
    const worth = ({ guide }: FlipPrinting) => guide.NM ?? Math.max(0, ...Object.values(guide));
    const found = new Map<string, MatchedListing>();
    for (const { printing } of [...printings].sort((a, b) => worth(a) - worth(b))) {
        const fitting = live.filter(item => !found.has(item.itemId) && fits(item.title!, printing));
        const checked = checkSales(fitting.map((item, index) => asSale(item, index, day)), printing, target.kind === "raw" ? { kind: "raw", condition: "any" } : target);
        for (const sale of checked) {
            if (!sale.counted) continue;
            const condition = target.kind === "raw" ? sale.condition : null;
            if (target.kind === "raw" && !(FLIP_CONDITIONS as readonly unknown[]).includes(condition)) continue;
            const item = fitting[sale.id]!, shipping = quoteShipping(item);
            found.set(item.itemId, { printing, condition: condition as ConditionCode | null, listing: {
                itemId: item.itemId, url: `https://www.ebay.com/itm/${item.itemId.split("|")[1]}`, itemCents: Math.round(sale.price * 100),
                shippingCents: shipping === null ? null : Math.round(shipping * 100), acceptsOffers: item.buyingOptions!.includes("BEST_OFFER"),
            } });
        }
    }
    return [...found.values()];
}
