import { isCents, isPrice, usd, type Cents } from "./money.ts";
import { assertBand, bandLabel, conditionDoubt, sameBand, type ConditionDoubt } from "./condition.ts";
import type { ActiveMarket, CheckedCopy, DeliveredPrice, PokescoutReference, ShopCardCondition, ValueBand } from "./contracts.ts";

// The Pokescout price next to the cheapest same-condition copy you can buy now,
// delivered, once the buyer asks for the eBay check. The active-market service
// does the triage and checking; this module re-checks the few rules that decide
// money on screen, so a contract slip can never crown a wrong copy: same band
// only, price parts that add up, an https eBay link, fresh quotes on a final or
// partial answer, no crown while checking, and the too-good gate.

/** A final answer's price confirmation older than this no longer counts. */
export const QUOTE_MAX_AGE_MS = 5 * 60 * 1000;
/** A quote dated further than this in the future is treated as broken. */
export const QUOTE_CLOCK_SKEW_MS = 60 * 1000;
/** A copy under this share of the Pokescout price counts only from a seller at or above TRUSTED_SELLER. */
export const TOO_GOOD_RATIO = 0.4;
export const TRUSTED_SELLER = { score: 50, percent: 98 } as const;

export type CopyExclusion = "other-band" | "price-mismatch" | "bad-link" | "quote-stale" | "too-good-to-be-true" | "duplicate";

export interface ShopComparison {
    band: ValueBand;
    bandLabel: string;
    doubt: ConditionDoubt;
    conditionNote: string | null;
    /** The Pokescout price for this band; null when there is none or it was for another band. */
    reference: PokescoutReference | null;
    /** "not-checked" until the buyer asks for the eBay check, or when the answer was for another band. */
    status: ActiveMarket["status"] | "not-checked";
    /** The cheapest re-checked copy. Null while checking, when nothing passed, or before a check. */
    buyNow: CheckedCopy | null;
    /** While checking: the lowest re-checked copy so far, shown but never crowned. */
    lowestSoFarCents: Cents | null;
    /** Re-checked copies, cheapest delivered first. */
    copies: CheckedCopy[];
    /** The service's typical price, kept only when every copy behind it survived the re-check. */
    typical: ActiveMarket["typical"];
    /** Pokescout price minus buy now. Null unless both exist. */
    gap: { cents: number; text: string } | null;
    /** e.g. "Copies in other conditions: LP from $138." when this band has none. */
    otherBands: string | null;
    /** Set when eBay calls are used up and the copies are from an earlier check. */
    cachedAt: string | null;
    excluded: { itemId: string; reason: CopyExclusion }[];
}

export interface CompareInput {
    card: ShopCardCondition;
    reference: PokescoutReference | null;
    /** Null until the buyer taps Check eBay copies. */
    market: ActiveMarket | null;
    now: string | Date;
}

export function deliveredOf(copy: CheckedCopy): DeliveredPrice {
    return { itemCents: copy.itemCents, shippingCents: copy.shippingCents, importCents: copy.importCents ?? 0, totalCents: copy.deliveredCents };
}

/**
 * Every part a valid amount and the total their sum. Import is null only for a
 * domestic copy; anything else that isn't whole cents (undefined, NaN, a
 * negative) fails, so an international copy with no import quote never passes.
 */
function addsUp(copy: CheckedCopy): boolean {
    if (copy.importCents !== null && !isCents(copy.importCents)) return false;
    const imports = copy.importCents ?? 0;
    return isPrice(copy.itemCents) && isCents(copy.shippingCents) && isPrice(copy.deliveredCents)
        && copy.itemCents + copy.shippingCents + imports === copy.deliveredCents;
}

/** Only an https link to eBay itself is ever shown as Open. */
export function isEbayLink(url: string): boolean {
    let parsed: URL;
    try { parsed = new URL(url); } catch { return false; }
    return parsed.protocol === "https:" && !parsed.username && !parsed.password && !parsed.port
        && (parsed.hostname === "ebay.com" || parsed.hostname.endsWith(".ebay.com"));
}

const trusted = (copy: CheckedCopy): boolean =>
    copy.seller.feedbackScore >= TRUSTED_SELLER.score && copy.seller.feedbackPct >= TRUSTED_SELLER.percent;

export function gapText(referenceCents: Cents, buyNowCents: Cents): string {
    const difference = referenceCents - buyNowCents;
    if (difference === 0) return "Same as the Pokescout price";
    return difference > 0 ? `${usd(difference)} under the Pokescout price` : `${usd(-difference)} over the Pokescout price`;
}

function otherBandsLine(market: ActiveMarket): string | null {
    const offers = market.otherBands.filter(other => isPrice(other.buyNowCents) && other.count > 0);
    if (!offers.length) return null;
    const kind = market.band.kind === "graded" ? "grades" : "conditions";
    return `Copies in other ${kind}: ${offers.map(other => `${bandLabel(other.band)} from ${usd(other.buyNowCents!)}`).join(", ")}.`;
}

export function compareToMarket(input: CompareInput): ShopComparison {
    const now = input.now instanceof Date ? input.now.getTime() : Date.parse(input.now);
    if (!Number.isFinite(now)) throw new RangeError(`now is not a valid time: ${String(input.now)}`);
    assertBand(input.card.band);
    const band = input.card.band;
    const { doubt, note } = conditionDoubt(input.card);
    // A price or a market for another band (the buyer just tapped a different chip) says nothing about this one.
    const reference = input.reference && sameBand(input.reference.band, band) && isPrice(input.reference.cents) ? input.reference : null;
    const market = input.market && sameBand(input.market.band, band) ? input.market : null;

    const excluded: ShopComparison["excluded"] = [];
    const seen = new Set<string>();
    const copies: CheckedCopy[] = [];
    for (const copy of market?.copies ?? []) {
        let reason: CopyExclusion | null = null;
        const quoted = Date.parse(copy.quotedAt);
        if (seen.has(copy.itemId)) reason = "duplicate";
        else if (!sameBand(copy.band, band)) reason = "other-band";
        else if (!addsUp(copy)) reason = "price-mismatch";
        else if (!isEbayLink(copy.url)) reason = "bad-link";
        else if ((market!.status === "final" || market!.status === "partial") && (!Number.isFinite(quoted) || now - quoted > QUOTE_MAX_AGE_MS || quoted - now > QUOTE_CLOCK_SKEW_MS)) reason = "quote-stale";
        else if (reference && copy.deliveredCents * 10_000 < reference.cents * Math.round(TOO_GOOD_RATIO * 10_000) && !trusted(copy)) reason = "too-good-to-be-true";
        seen.add(copy.itemId);
        if (reason) excluded.push({ itemId: copy.itemId, reason });
        else copies.push(copy);
    }
    copies.sort((a, b) => a.deliveredCents - b.deliveredCents || (a.itemId < b.itemId ? -1 : a.itemId > b.itemId ? 1 : 0));

    const crownable = market !== null && market.status !== "checking" && market.status !== "none";
    const buyNow = crownable ? copies[0] ?? null : null;
    // Only a copy that survived the re-check may show a price, even as "lowest so far".
    const lowestSoFar = market?.status === "checking" ? copies[0]?.deliveredCents ?? null : null;
    const typical = crownable && market.typical && excluded.length === 0 && isPrice(market.typical.cents) ? market.typical : null;

    return {
        band,
        bandLabel: bandLabel(band),
        doubt,
        conditionNote: note,
        reference,
        status: market ? market.status : "not-checked",
        buyNow,
        lowestSoFarCents: lowestSoFar,
        copies,
        typical,
        gap: reference && buyNow ? { cents: reference.cents - buyNow.deliveredCents, text: gapText(reference.cents, buyNow.deliveredCents) } : null,
        otherBands: market && !buyNow && market.status !== "checking" ? otherBandsLine(market) : null,
        cachedAt: market?.status === "paused" ? market.cachedAt : null,
        excluded,
    };
}
