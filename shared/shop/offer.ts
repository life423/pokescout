import { assertCents, assertPrice, roundDownClean, scaleDown, usd, type Cents } from "./money.ts";
import { assertTaxContext, ebayOutTheDoor, maxShelfPrice, soldOutTheDoor, taxNote } from "./tax.ts";
import { deliveredOf, type ShopComparison } from "./compare.ts";
import type { ConditionDoubt } from "./condition.ts";
import type { DeliveredPrice, OfferStance, TaxContext } from "./contracts.ts";

// The in-store offer: the most to pay and an opening offer, each with plain
// reasons. The most to pay starts as the Pokescout price; after the buyer's
// eBay check it is the lower of that and the cheapest checked copy delivered.
// The opening is a discount below it that grows with how hard the buyer wants
// to bargain and with what we don't know.

/** Above `upTo` cents of most-to-pay the next tier applies; the last tier has no ceiling. */
export interface CounterTier { upTo: Cents | null; share: number }

/**
 * Opening-offer discounts as fractions of the most to pay. All of them are
 * settings: pass a different OfferTuning to change them.
 *
 * - `stance`: the starting discount the buyer picks. Shops usually buy at 60–75%
 *   of market and sell at 100–120%, so even firm stays a credible first number.
 * - `condition`: added when the card's condition came from one photo (small
 *   wear hides) or is a range the photo couldn't settle. Slab labels and the
 *   buyer's own pick add nothing.
 * - `thin`: added when the numbers are thin; each part is a reason they could
 *   be off, and together they stop at `thin.cap`. The eBay parts apply only
 *   after the buyer has run the eBay check.
 * - `spread`: when the Pokescout price and buy now disagree, the true price is
 *   less certain. Adds `weight × (gap ÷ the higher price)`, rounded to a whole
 *   percent, up to `cap`.
 * - `min` and `max` bound the total: some room to bargain always, and never so
 *   low that the offer reads as a lowball and ends the conversation.
 * - `counter`: a sticker up to `share` over the most to pay still gets a
 *   counter-offer; above it, walk away. The share shrinks as cards get pricier:
 *   a $3 card stickered at $4.50 is normal, a $600 card stickered $900 is not.
 *   Shop guides put normal stickers at 10–20% over market, with pricey cards
 *   closer to it, so every tier leaves room above that.
 */
export interface OfferTuning {
    stance: Record<OfferStance, number>;
    condition: Record<Exclude<ConditionDoubt, "none">, number>;
    thin: { noSales: number; fewSales: number; noCopy: number; fewCopies: number; fewCopiesBelow: number; cap: number };
    spread: { weight: number; cap: number };
    min: number;
    max: number;
    counter: CounterTier[];
}

export const OFFER_TUNING: OfferTuning = {
    stance: { quick: 0.05, fair: 0.10, firm: 0.15 },
    condition: { "one-photo": 0.03, range: 0.05 },
    thin: { noSales: 0.06, fewSales: 0.04, noCopy: 0.03, fewCopies: 0.04, fewCopiesBelow: 3, cap: 0.08 },
    spread: { weight: 0.6, cap: 0.10 },
    min: 0.05,
    max: 0.30,
    counter: [{ upTo: 2_000, share: 0.5 }, { upTo: 10_000, share: 0.35 }, { upTo: 50_000, share: 0.25 }, { upTo: null, share: 0.2 }],
};

export const DEFAULT_STANCE: OfferStance = "fair";

/** The numbers one card is priced from. */
export interface OfferPrices {
    bandLabel: string;
    doubt: ConditionDoubt;
    /** True for Any condition, which gets no offer. */
    anyCondition: boolean;
    reference: { cents: Cents; estimated: boolean; salesUsed: number } | null;
    /** Whether the eBay check has answered for this band (finished, partial, paused on an earlier check, or found none). */
    checked: boolean;
    buyNow: DeliveredPrice | null;
    /** How many re-checked copies are for sale in the band now. */
    copiesForSale: number;
}

export interface OfferOptions {
    stance?: OfferStance;
    /** When given, every price is a shelf price that costs the same as the eBay side after tax. */
    tax?: TaxContext | null;
    tuning?: OfferTuning;
}

export type OfferFactorKey = "stance" | "condition" | "thin" | "spread" | "min" | "max";

/** One part of the opening discount, in whole basis points (100 = 1%). `min` and `max` are corrections and may be negative. */
export interface OfferFactor { key: OfferFactorKey; basisPoints: number; phrase: string }

export interface CardPricing {
    /** The most to pay, as a shelf price. */
    walkAwayCents: Cents;
    walkAwayFrom: "buy-now" | "pokescout";
    /** The price behind it before tax: the Pokescout price or the copy's delivered total. */
    walkAwayEbayCents: Cents;
    /** Most to pay less the discount, before rounding to a clean number. */
    openingBeforeRoundingCents: Cents;
    discountBasisPoints: number;
    factors: OfferFactor[];
    basis: "both" | "pokescout-only" | "buy-now-only";
    /** Plain line about tax, when tax was applied and it changes anything. */
    taxNote: string | null;
    /** Shelf prices of each side after tax, when tax was applied. */
    shelf: { pokescout: Cents | null; buyNow: Cents | null } | null;
}

/**
 * buy: the sticker is at or under the opening. fair: between the opening and
 * the most to pay, so paying it is fine. counter: over the most to pay but
 * within the counter limit. walk-away: over the limit.
 */
export type Verdict = "buy" | "fair" | "counter" | "walk-away" | "no-shop-price";

export interface ShopOffer extends CardPricing {
    /** The clean opening offer; never above the shop's own price. */
    openingCents: Cents;
    shopPriceCents: Cents | null;
    stance: OfferStance;
    verdict: Verdict;
    headline: string;
    /** Plain lines for the card, most important first. */
    reasons: string[];
}

export type OfferResult = { ok: true; offer: ShopOffer } | { ok: false; reason: "no-prices" | "any-condition"; headline: string };

const POINTS = 10_000;
const bp = (fraction: number): number => Math.round(fraction * POINTS);
const pct = (points: number): string => `${Number((points / 100).toFixed(2))}%`;

export function assertTuning(tuning: OfferTuning): void {
    const fractions: [string, number][] = [
        ...Object.entries(tuning.stance).map(([k, v]) => [`stance.${k}`, v] as [string, number]),
        ...Object.entries(tuning.condition).map(([k, v]) => [`condition.${k}`, v] as [string, number]),
        ["thin.noSales", tuning.thin.noSales], ["thin.fewSales", tuning.thin.fewSales], ["thin.noCopy", tuning.thin.noCopy],
        ["thin.fewCopies", tuning.thin.fewCopies], ["thin.cap", tuning.thin.cap], ["spread.weight", tuning.spread.weight], ["spread.cap", tuning.spread.cap],
        ["min", tuning.min], ["max", tuning.max],
        ...tuning.counter.map((tier, i) => [`counter[${i}].share`, tier.share] as [string, number]),
    ];
    for (const [name, value] of fractions) if (!Number.isFinite(value) || value < 0 || value >= 1) throw new RangeError(`offer tuning ${name} must be from 0 to below 1, got ${value}`);
    if (!Number.isSafeInteger(tuning.thin.fewCopiesBelow) || tuning.thin.fewCopiesBelow < 0) throw new RangeError("offer tuning thin.fewCopiesBelow must be a whole number");
    if (tuning.min > tuning.max) throw new RangeError("offer tuning min is above max");
    if (!tuning.counter.length || tuning.counter.at(-1)!.upTo !== null) throw new RangeError("offer tuning counter must end with a tier that has no ceiling");
    tuning.counter.slice(0, -1).forEach((tier, i) => {
        assertPrice(`counter[${i}].upTo`, tier.upTo);
        if (i > 0 && tier.upTo! <= tuning.counter[i - 1]!.upTo!) throw new RangeError("offer tuning counter ceilings must rise");
    });
}

export function offerPricesFrom(comparison: ShopComparison): OfferPrices {
    const reference = comparison.reference;
    return {
        bandLabel: comparison.bandLabel,
        doubt: comparison.doubt,
        anyCondition: comparison.band.kind === "raw" && comparison.band.condition === "any",
        reference: reference ? { cents: reference.cents, estimated: reference.estimated, salesUsed: reference.salesUsed } : null,
        checked: comparison.status === "final" || comparison.status === "partial" || comparison.status === "paused" || comparison.status === "none",
        buyNow: comparison.buyNow ? deliveredOf(comparison.buyNow) : null,
        copiesForSale: comparison.copies.length,
    };
}

const STANCE_PHRASE: Record<OfferStance, string> = { quick: "for a quick deal", fair: "for a fair bargain", firm: "to bargain firmly" };

/** Most to pay and unrounded opening for one card, or null with no price at all. */
export function priceCard(prices: OfferPrices, options: OfferOptions = {}): CardPricing | null {
    const tuning = options.tuning ?? OFFER_TUNING;
    assertTuning(tuning);
    const stance = options.stance ?? DEFAULT_STANCE;
    if (!Object.hasOwn(tuning.stance, stance)) throw new RangeError(`unknown offer stance ${String(stance)}`);
    const tax = options.tax ?? null;
    if (tax) assertTaxContext(tax);
    const { reference, buyNow } = prices;
    if (reference) assertPrice("Pokescout price", reference.cents);
    if (buyNow) {
        assertPrice("buy now total", buyNow.totalCents);
        for (const [name, value] of Object.entries(buyNow)) assertCents(`buy now ${name}`, value);
        if (buyNow.itemCents + buyNow.shippingCents + buyNow.importCents !== buyNow.totalCents) throw new RangeError("buy now parts don't add up to its total");
    }
    if (prices.anyCondition || (!reference && !buyNow)) return null;

    // The lower of the two, compared as what each costs after tax when tax is known.
    const refShelf = reference ? (tax ? maxShelfPrice(soldOutTheDoor(reference.cents, tax), tax) : reference.cents) : null;
    const buyShelf = buyNow ? (tax ? maxShelfPrice(ebayOutTheDoor(buyNow, tax), tax) : buyNow.totalCents) : null;
    const fromBuyNow = buyShelf !== null && (refShelf === null || buyShelf < refShelf);
    const walkAwayCents = fromBuyNow ? buyShelf! : refShelf!;
    const walkAwayEbayCents = fromBuyNow ? buyNow!.totalCents : reference!.cents;

    const factors: OfferFactor[] = [];
    const push = (key: OfferFactorKey, points: number, phrase: string) => { if (points > 0) factors.push({ key, basisPoints: points, phrase }); };
    push("stance", bp(tuning.stance[stance]), STANCE_PHRASE[stance]);
    if (prices.doubt !== "none") {
        push("condition", bp(tuning.condition[prices.doubt]), prices.doubt === "range" ? "for the unsure condition" : "because condition came from one photo");
    }

    const thin: { points: number; clause: string }[] = [];
    if (!reference) thin.push({ points: bp(tuning.thin.noSales), clause: "there's no Pokescout price" });
    else if (reference.estimated) thin.push({ points: bp(tuning.thin.fewSales), clause: "few sales sit behind the Pokescout price" });
    if (prices.checked && !buyNow) thin.push({ points: bp(tuning.thin.noCopy), clause: "no checked copy is for sale on eBay" });
    else if (buyNow && prices.copiesForSale < tuning.thin.fewCopiesBelow) thin.push({ points: bp(tuning.thin.fewCopies), clause: "few copies are for sale on eBay" });
    const counted = thin.filter(part => part.points > 0);
    push("thin", Math.min(bp(tuning.thin.cap), counted.reduce((total, part) => total + part.points, 0)), `because ${counted.map(part => part.clause).join(" and ")}`);

    if (reference && buyNow) {
        const high = Math.max(reference.cents, buyNow.totalCents);
        const difference = Math.abs(reference.cents - buyNow.totalCents);
        // Whole percent: weight × relative gap, rounded half up, capped.
        const raw = Math.round(difference * bp(tuning.spread.weight) * 100 / high / POINTS) * 100;
        push("spread", Math.min(bp(tuning.spread.cap), raw), `because the Pokescout price and eBay differ by ${usd(difference)}`);
    }

    let discount = factors.reduce((total, factor) => total + factor.basisPoints, 0);
    if (discount > bp(tuning.max)) {
        factors.push({ key: "max", basisPoints: bp(tuning.max) - discount, phrase: `capped at ${pct(bp(tuning.max))} so it stays a serious offer` });
        discount = bp(tuning.max);
    } else if (discount < bp(tuning.min)) {
        factors.push({ key: "min", basisPoints: bp(tuning.min) - discount, phrase: `raised to the ${pct(bp(tuning.min))} minimum` });
        discount = bp(tuning.min);
    }

    return {
        walkAwayCents,
        walkAwayFrom: fromBuyNow ? "buy-now" : "pokescout",
        walkAwayEbayCents,
        openingBeforeRoundingCents: scaleDown(walkAwayCents, POINTS - discount),
        discountBasisPoints: discount,
        factors,
        basis: reference && buyNow ? "both" : reference ? "pokescout-only" : "buy-now-only",
        taxNote: tax ? taxNote(tax, fromBuyNow ? buyNow!.shippingCents : 0) : null,
        shelf: tax ? { pokescout: refShelf, buyNow: buyShelf } : null,
    };
}

/** "Open 13% under that: 10% for a fair bargain, 3% because condition came from one photo." */
export function discountLine(pricing: CardPricing): string {
    const parts = pricing.factors.filter(factor => factor.key !== "min" && factor.key !== "max").map(factor => `${pct(factor.basisPoints)} ${factor.phrase}`);
    const correction = pricing.factors.find(factor => factor.key === "min" || factor.key === "max");
    const listed = [...parts, ...correction ? [correction.phrase] : []];
    return `Open ${pct(pricing.discountBasisPoints)} under that${listed.length ? `: ${listed.join(", ")}` : ""}.`;
}

/** Why the most to pay is what it is, in the same numbers the screen shows. */
export function walkAwayLine(pricing: CardPricing, prices: OfferPrices): string {
    const walk = usd(pricing.walkAwayCents);
    const copy = `the cheapest checked ${prices.bandLabel} copy`;
    if (pricing.shelf) {
        // With tax the two sides are compared as shelf prices, so the line says those, never a pre-tax number beside a shelf one.
        const sides = [
            pricing.shelf.pokescout !== null ? `the Pokescout price works out to ${usd(pricing.shelf.pokescout)}` : null,
            pricing.shelf.buyNow !== null ? `${copy} to ${usd(pricing.shelf.buyNow)}` : null,
        ].filter(Boolean);
        return `Most to pay ${walk} on the shelf. After tax, ${sides.join(" and ")}.`;
    }
    if (pricing.basis === "pokescout-only") return `Most to pay ${walk}, the Pokescout price.`;
    if (pricing.basis === "buy-now-only") return `Most to pay ${walk}, what ${copy} costs delivered.`;
    return pricing.walkAwayFrom === "buy-now"
        ? `Most to pay ${walk}: ${copy} costs that delivered, under the ${usd(prices.reference!.cents)} Pokescout price.`
        : `Most to pay ${walk}, the Pokescout price. The cheapest checked copy is ${usd(prices.buyNow!.totalCents)} delivered.`;
}

/** "A checked LP copy is $138 delivered on eBay." or "The Pokescout price for LP is $150." */
export function evidenceSentence(pricing: CardPricing, label: string): string {
    return pricing.walkAwayFrom === "buy-now"
        ? `A checked ${label} copy is ${usd(pricing.walkAwayEbayCents)} delivered on eBay.`
        : `The Pokescout price for ${label} is ${usd(pricing.walkAwayEbayCents)}.`;
}

/** The share over the most to pay that still gets a counter-offer, for this price. */
export function counterShare(walkAwayCents: Cents, tuning: OfferTuning = OFFER_TUNING): number {
    return tuning.counter.find(tier => tier.upTo === null || walkAwayCents <= tier.upTo)!.share;
}

/** The highest sticker that still gets a counter-offer rather than a walk-away. */
export function counterLimit(walkAwayCents: Cents, tuning: OfferTuning = OFFER_TUNING): Cents {
    return walkAwayCents + scaleDown(walkAwayCents, bp(counterShare(walkAwayCents, tuning)));
}

export interface OfferInput extends OfferPrices, OfferOptions {
    /** The shop's sticker price, typed by the buyer. Above zero. */
    shopPriceCents?: Cents | null;
}

export function suggestOffer(input: OfferInput): OfferResult {
    const stance = input.stance ?? DEFAULT_STANCE;
    const shop = input.shopPriceCents ?? null;
    if (shop !== null) assertPrice("shop price", shop);
    if (input.anyCondition) return { ok: false, reason: "any-condition", headline: "Pick a condition to get an offer. Worn and clean copies sell for very different amounts." };
    const pricing = priceCard(input, input);
    if (!pricing) return { ok: false, reason: "no-prices", headline: `No Pokescout price for ${input.bandLabel} yet, so there's no offer to suggest.` };

    const clean = roundDownClean(pricing.openingBeforeRoundingCents);
    const walk = usd(pricing.walkAwayCents);
    const under = pricing.walkAwayFrom === "buy-now" ? "the cheapest checked copy on eBay" : "the Pokescout price";
    let verdict: Verdict, headline: string, opening = clean;
    if (shop === null) { verdict = "no-shop-price"; headline = `Open at ${usd(clean)}. Don't go above ${walk}.`; }
    else if (shop <= clean) { verdict = "buy"; opening = shop; headline = `Good price at ${usd(shop)}. Buy it.`; }
    else if (shop <= pricing.walkAwayCents) {
        verdict = "fair";
        headline = shop === pricing.walkAwayCents
            ? `Offer ${usd(clean)}. ${usd(shop)} is the same as ${under}, so paying it is fair.`
            : `Offer ${usd(clean)}. ${usd(shop)} is already under ${under}, so paying it is fair.`;
    }
    else if (shop <= counterLimit(pricing.walkAwayCents, input.tuning ?? OFFER_TUNING)) { verdict = "counter"; headline = `Counter at ${usd(clean)}. Don't go above ${walk}.`; }
    else { verdict = "walk-away"; headline = `Walk away at ${usd(shop)}. ${evidenceSentence(pricing, input.bandLabel)}`; }

    const reasons: string[] = [];
    if (input.doubt === "range") reasons.push(`The photo can't settle the condition, so the offer uses ${input.bandLabel} prices.`);
    if (verdict === "buy") reasons.push(`The shop's ${usd(shop!)} is already at or under a fair opening of ${usd(clean)}.`);
    reasons.push(walkAwayLine(pricing, input), discountLine(pricing));
    if (shop !== null && shop > pricing.walkAwayCents) reasons.push(`The shop asks ${usd(shop - pricing.walkAwayCents)} more than that.`);
    if (input.reference?.estimated) reasons.push(`Few sales sit behind the Pokescout price, so treat ${usd(input.reference.cents)} as a rough guide.`);
    if (pricing.taxNote) reasons.push(pricing.taxNote);

    return { ok: true, offer: { ...pricing, openingCents: opening, shopPriceCents: shop, stance, verdict, headline, reasons } };
}
