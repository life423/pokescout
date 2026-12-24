import { normalizeCardNumber } from "../../shared/card-number.ts";
import { typedSlab } from "../../shared/card-search.ts";
import type { FlipListing } from "../../shared/calculators/market.ts";
import { FLIP_CONDITIONS } from "../../shared/flips.ts";
import type { CardPrinting, SoldSale, ValueTarget } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { setKey, setSearchNames } from "../../shared/sets.ts";
import { canonicalCatalogName } from "../identity/catalog-name.ts";
import { excludedTitle, wrongForm } from "../search/card-search.ts";
import { checkSales, namesNumber, namesReprint } from "../value/clean.ts";
import { namesCard, titleEdition } from "../value/printing.ts";

// Which exact card and condition each listing is, from its title alone. The rules that decide
// whether a sale may price a card also decide whether a copy may be bought as that card, plus
// stricter ones: a wrong match here costs money, so a title that leaves a doubt is left out.

export interface FlipItem {
    itemId: string;
    title?: string;
    price?: { value?: string; currency?: string };
    /** An auction's highest bid so far; its `price` can be missing. */
    currentBidPrice?: { value?: string; currency?: string };
    bidCount?: number;
    buyingOptions?: string[];
    itemGroupType?: string;
    itemEndDate?: string;
    itemCreationDate?: string;
    seller?: { username?: string; feedbackPercentage?: string };
    image?: { imageUrl?: string };
}
/** `onlyFoil`: the catalog has no other finish of this card, so "holo" and "reverse holo" both mean this one. */
export type FoilPrinting = CardPrinting & { onlyFoil?: true };
/** One printing of a card with the catalog's price per condition, in dollars. */
export interface FlipPrinting { printing: FoilPrinting; guide: Partial<Record<ConditionCode, number>> }
/** What a search is for: raw copies in the condition each title states, or one exact slab. */
export type FlipKind = { kind: "raw" } | Extract<ValueTarget, { kind: "graded" }>;
/** `stated` is false when the title gives no condition: the copy is taken as Near Mint only until its listing and photos are checked. */
export interface MatchedListing { printing: CardPrinting; condition: ConditionCode | null; stated: boolean; /** Its photos passed. */ checked?: boolean; image: string | null; listing: FlipListing }

const MIN_FEEDBACK = 95;
// Later prints that carry the original card's name and number.
const REPRINT = /\b(?:celebrations?|ccc|classic collection|anniversary|25th|30th|world championships?|championship deck)\b/i;

/** Which anniversary reprint a set or title names: Celebrations (2021) or 30th Celebration (2026). */
const anniversary = (text: string) => /\b30th\b/i.test(text) ? "30th" : /\b(?:celebrations?|ccc|cel25c?|classic collection|25th)\b/i.test(text) ? "25th" : null;

/** The seller is pointing at a flaw the title won't name. */
const WARNING = /\b(?:please read|must read|(?:see|read) (?:desc\w*|photos?|pics?|pictures?|notes?)|as[\s-]is|flaws?|flawed|scratch\w*|dent(?:s|ed)?|bends?|stain\w*|whitening)\b/i;
/** Novelty copies of famous cards, sold under the real card's number. */
const NOVELTY = /\b(?:gold(?:en)?[\s-]*(?:foil|metal|plated|card)|24k|metal|novelty|fan[\s-]?made)\b/i;
// Spellings the sale rules miss.
const OTHER_LANGUAGE = /\b(?:portug\w*|brazil\w*|jap|jpn?|dutch|polish|russian)\b|[\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Han}\p{Script=Hangul}]/iu;
/** Japanese set codes, such as SV2a, S12a, SM8b and M2a. English codes and card numbers have no letter after the digits. */
const JAPANESE_SET = /\b(?:sv|sm|s|m)\d{1,2}[a-z]\b/i;
/** A copy asking under this share of its card's usual price is almost never that card in that condition. */
export const TOO_CHEAP = 0.4;

const words = (text: string) => ` ${canonicalCatalogName(text)} `;
function namesSet(title: string, set: string): boolean {
    const written = ` ${setKey(title)} `;
    return setSearchNames(set).some(name => written.includes(` ${name} `));
}
/** The one card of its name, so sellers write neither its number nor the catch-all set the catalog files it under. */
export const knownByName = (name: string) => canonicalCatalogName(name) === "ancient mew";
/** The number as a fraction, the set with the number, or a number only this set could use (SWSH101). */
function namesPrinting(title: string, { name, number, set }: CardPrinting): boolean {
    if (knownByName(name)) return true;
    if (!namesNumber(title, number)) return false;
    const own = normalizeCardNumber(number);
    const fraction = (title.match(/\b[a-z]*\d+[a-z]*\s*\/\s*[a-z]*\d+[a-z]*\b/ig) ?? []).some(value => namesNumber(value, number));
    return fraction && own?.total !== null || namesSet(title, set) || Boolean(own?.numberPrefix && own.total === null && own.numberPrefix.length > 1);
}
/** Shadowless and 1st Edition copies cost several times more, so the title has to say so. */
function editionFits(title: string, edition: CardPrinting["edition"]): boolean {
    if (edition === "first-edition") return titleEdition(title) === "first-edition";
    if (edition === "shadowless") return titleEdition(title) === "shadowless" && !/\b(?:not|non)[\s-]*shadowless\b/i.test(title);
    return true;
}
/** Base Set cards were reprinted under the same number, so the title has to place the card in 1999. An anniversary reprint has
 * its original's name and number, and the original can cost many times more, so the title has to name the reprint. */
function originalFits(title: string, set: string): boolean {
    if (REPRINT.test(title) && !REPRINT.test(set)) return false;
    if (/\b(?:celebrations?|classic collection)\b/i.test(set)) return anniversary(title) === anniversary(set);
    if (setKey(set) !== "base set") return true;
    return !namesReprint(title, set) && /\b(?:base|1999|wotc|wizards|unlimited|shadowless|1st)\b/i.test(title);
}
function finishFits(title: string, finish: CardPrinting["finish"]): boolean {
    const reverse = /\brev(?:erse)?\b/i.test(title), plain = /\bnon[\s-]?(?:holo|foil)/i.test(title);
    if (finish === "reverse-holo") return reverse;
    if (reverse) return false;
    return finish === "holo" ? !plain : plain || !/\bholo/i.test(title);
}
/** The title names the card. With the full number in it, sellers often leave the "ex" out. */
function namesIt(title: string, name: string, { number }: CardPrinting): boolean {
    const plain = name.replace(/ ex$/, "");
    return namesCard(words(title), name) || plain !== name && number.includes("/") && title.replace(/\s/g, "").includes(number) && namesCard(words(title), plain) && !wrongForm(title, plain);
}
function fits(title: string, printing: CardPrinting): boolean {
    const name = canonicalCatalogName(printing.name);
    if (!namesIt(title, name, printing) || wrongForm(title, name) || !namesPrinting(title, printing) || !finishFits(title, printing.finish)) return false;
    return !NOVELTY.test(title) && !OTHER_LANGUAGE.test(title) && !JAPANESE_SET.test(title) && editionFits(title, printing.edition) && originalFits(title, printing.set);
}
/** "PSA 10 potential" is a raw card and a hopeful seller. */
const HOPES = /\b(?:(?:psa|cgc|bgs)\s*(?:9(?:\.5)?|10)\s*(?:potential|contender|candidate|worthy|ready|quality)|(?:potential|possible)\s+(?:psa|cgc|bgs)\s*(?:9(?:\.5)?|10))\b/ig;
/** A listing in the shape the sale checks read. */
function asSale(item: FlipItem, id: number, day: string): SoldSale {
    const title = item.title!.replace(HOPES, " "), slab = typedSlab(title);
    // "Lv.X 143/147" reads as "x 143", a lot of 143 cards.
    return { id, title: title.replace(/\blv\.?[\s-]*x\b/ig, "LVX"), price: Number(item.price!.value), currency: "USD", soldOn: day, saleType: "fixed_price", grader: slab?.grader ?? null, grade: slab?.grade ?? null,
        qualifier: null, variant: null, attribution: "unknown", sellerCountry: "US", url: null, itemId: item.itemId };
}
const isAuction = (item: FlipItem) => Boolean(item.buyingOptions?.includes("AUCTION"));
function forSale(item: FlipItem, now: number, auctions: boolean): boolean {
    const price = Number(item.price?.value), feedback = Number.parseFloat(item.seller?.feedbackPercentage ?? "");
    return /^v1\|\d{9,15}\|0$/.test(item.itemId) && Boolean(item.title) && !item.itemGroupType && !excludedTitle(item.title!) && !WARNING.test(item.title!) &&
        item.price?.currency === "USD" && Number.isFinite(price) && price > 0 &&
        (isAuction(item) ? auctions && Date.parse(item.itemEndDate ?? "") > now : Boolean(item.buyingOptions?.includes("FIXED_PRICE"))) &&
        !(item.itemEndDate && Date.parse(item.itemEndDate) <= now) && !(feedback < MIN_FEEDBACK);
}

/** Each copy's printing and condition. A title that fits two printings counts as the cheaper one. `left` gets each copy left out, and why.
 * Auctions are left out unless asked for; one is priced at its current bid, however low. */
export function matchListings<T extends FlipItem>(all: readonly T[], printings: readonly FlipPrinting[], target: FlipKind, now: Date, quoteShipping: (item: T) => number | null, left?: (itemId: string, reason: string) => void, auctions = false): MatchedListing[] {
    const items = all.map(item => isAuction(item) && item.currentBidPrice ? { ...item, price: item.currentBidPrice } : item);
    const live = items.filter(item => forSale(item, now.getTime(), auctions)), day = now.toISOString().slice(0, 10);
    const worth = ({ guide }: FlipPrinting) => guide.NM ?? Math.max(0, ...Object.values(guide));
    const found = new Map<string, MatchedListing>(), reasons = new Map(items.map(({ itemId }) => [itemId, "not for sale as this kind of listing"]));
    for (const { itemId } of live) reasons.set(itemId, "title names another card or printing");
    for (const { printing, guide } of [...printings].sort((a, b) => worth(a) - worth(b))) {
        const fitting = live.filter(item => !found.has(item.itemId) && fits(item.title!, printing));
        const checked = checkSales(fitting.map((item, index) => asSale(item, index, day)), printing, target.kind === "raw" ? { kind: "raw", condition: "any" } : target);
        for (const sale of checked) {
            const { itemId } = fitting[sale.id]!;
            if (!sale.counted) { reasons.set(itemId, `title rules: ${sale.reason}`); continue; }
            const stated = target.kind !== "raw" || sale.condition !== "unknown";
            const condition = target.kind !== "raw" ? null : stated ? sale.condition : "NM";
            if (target.kind === "raw" && !(FLIP_CONDITIONS as readonly unknown[]).includes(condition)) { reasons.set(itemId, "damaged"); continue; }
            const item = fitting[sale.id]!, shipping = quoteShipping(item), usual = condition ? guide[condition as ConditionCode] : undefined;
            if (usual && !isAuction(item) && sale.price + (shipping ?? 0) < usual * TOO_CHEAP) { reasons.set(itemId, "too cheap to be this card"); continue; }
            found.set(item.itemId, { printing, condition: condition as ConditionCode | null, stated, image: item.image?.imageUrl ?? null, listing: {
                itemId: item.itemId, title: item.title, url: `https://www.ebay.com/itm/${item.itemId.split("|")[1]}`, itemCents: Math.round(sale.price * 100),
                shippingCents: shipping === null ? null : Math.round(shipping * 100), acceptsOffers: !isAuction(item) && item.buyingOptions!.includes("BEST_OFFER"),
                ...(isAuction(item) && { auction: { endsAt: new Date(item.itemEndDate!).toISOString(), bids: item.bidCount ?? 0 } }),
                ...(Number.isFinite(Date.parse(item.itemCreationDate ?? "")) && { listedAt: new Date(item.itemCreationDate!).toISOString() }),
            } });
        }
    }
    if (left) for (const [itemId, reason] of reasons) if (!found.has(itemId)) left(itemId, reason);
    return [...found.values()];
}
