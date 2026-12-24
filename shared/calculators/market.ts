import { FLIP_COSTS, FLIP_TARGETS, RESALE_ROOM, roomFor, type CardKind, type Cents, type FlipCosts, type FlipTargets } from "./costs.ts";
import { daysToSell, flip, mostToPay, rankFlips, saleProceeds, type Flip, type FlipOrder, type ResaleEstimate } from "./flip.ts";

import { CONDITION_NAMES } from "../photo-grade.ts";
import type { FlipCondition } from "../flips.ts";

// Turns what's for sale now into flips: every copy of every card is priced
// against its other copies, and the best copy stands for its card.

export interface FlipListing {
    itemId: string;
    /** The seller's own title. */
    title?: string;
    url: string;
    itemCents: Cents;
    /** Null when the listing hasn't quoted shipping. */
    shippingCents: Cents | null;
    importCents?: Cents;
    acceptsOffers: boolean;
    /** When the seller listed it. */
    listedAt?: string;
    /** True when nobody has looked at its photos, so it can't be called a flip. */
    unchecked?: boolean;
    /** Set on an auction, whose price is its current bid (or the opening one) and will likely climb. */
    auction?: { endsAt: string; bids: number };
}

/** One exact card in one condition or grade, with its matching copies for sale. */
export interface FlipCard {
    id: string;
    name: string;
    set: string;
    number: string;
    imageUrl: string | null;
    condition: { kind: "raw"; label: string } | { kind: "graded"; grader: string; grade: string };
    /** Null when there's nothing to base a price on. */
    resale: ResaleEstimate | null;
    listings: FlipListing[];
    /** Copies under the resale price whose titles don't give a condition, so they aren't counted in the wait. */
    unstatedCopies?: number;
}

/** What a search hasn't got to yet. */
export interface FlipCoverage {
    /** Cards with a resale price worked out, of all that are for sale. */
    priced: number;
    cards: number;
    /** How many more one more round prices. */
    next: number;
    /** Copies that look like flips but whose photos nobody has checked, so they aren't shown as flips. */
    uncheckedCopies: number;
    /** Every card counted above with the conditions its copies could be in, so the counts can follow a choice of conditions. */
    byCard?: { conditions: FlipCondition[]; state: "priced" | "open" | "failed" }[];
    /** The condition of each copy in `uncheckedCopies`, or null where the seller hasn't said. */
    uncheckedIn?: (FlipCondition | null)[];
}
/** How many cards one round prices. Each one reads its recorded sales, up to 121 credits. */
export const PRICED_CARDS = 8;

export interface FlipMarket {
    /** What the search matched, as shown in headings: a set's name or a card's. */
    label: string;
    cards: FlipCard[];
    /** True for made-up prices, which the page says out loud. */
    sample?: boolean;
    /** True when the search ended before every card was checked. */
    partial?: boolean;
    /** When eBay was read. */
    searchedAt?: string;
    /** Cards whose listings were read. */
    checked?: number;
    /** Set while there are cards or copies left to check. */
    coverage?: FlipCoverage;
    /** The search that checks the next batch of cards, when there is one. */
    next?: string;
    /** True for the search of auctions ending soon: its flips are auctions, to bid on up to the limit. */
    auctions?: boolean;
    /** The watch for new listings: when it last looked, and at how many cards. */
    watch?: { checkedAt: string; cards: number };
}

export interface FlipSettings { costs: FlipCosts; targets: FlipTargets }
export const FLIP_DEFAULTS: FlipSettings = { costs: FLIP_COSTS, targets: FLIP_TARGETS };

export interface CardFlips {
    card: FlipCard;
    /** Every copy for sale, best first. Empty without a resale price. */
    flips: Flip[];
    /** The best copy when it meets the goals, at its price or with an offer. */
    best: Flip | null;
    /** The most to pay with shipping included; null when no price meets the goals. */
    limitCents: Cents | null;
    /** With shipping, where the profit at the estimated resale price runs out. */
    breakEvenCents: Cents | null;
    /** How far below the estimate the limit is planned for, as a share. */
    room: number;
    /** Too few matching sales for a firm price. */
    estimated: boolean;
    daysToSell: number | null;
}

export const isFlip = (f: Flip): boolean => f.verdict === "buy" || f.verdict === "offer";
export const kindOf = (card: FlipCard): CardKind => card.condition.kind;
const deliveredCents = (listing: FlipListing, costs: FlipCosts): Cents => listing.itemCents + (listing.shippingCents ?? costs.unquotedShippingCents) + (listing.importCents ?? 0);

/** The part of a market in these conditions, with its coverage counted again; none means any. Slabs are never left out. */
export function inConditions(market: FlipMarket, wanted: readonly FlipCondition[]): FlipMarket {
    if (!wanted.length) return market;
    const names = wanted.map(code => CONDITION_NAMES[code]), { coverage, ...rest } = market;
    const cards = market.cards.filter(({ condition }) => condition.kind === "graded" || names.includes(condition.label));
    if (!coverage?.byCard) return { ...market, cards };
    const byCard = coverage.byCard.filter(({ conditions }) => !conditions.length || conditions.some(code => wanted.includes(code)));
    const uncheckedIn = coverage.uncheckedIn?.filter(code => !code || wanted.includes(code)) ?? [], left = byCard.filter(({ state }) => state === "open").length;
    return { ...rest, cards, ...((left > 0 || uncheckedIn.length > 0) && { coverage: { priced: byCard.filter(({ state }) => state === "priced").length, cards: byCard.length, next: Math.min(left, PRICED_CARDS), uncheckedCopies: uncheckedIn.length, byCard, uncheckedIn } }) };
}

/** A copy that meets these goals but whose photos weren't checked is left out: loosened goals must not turn an unseen copy into a flip.
 * Each one left out shortens the queue ahead of the others, so the rest are worked out again. */
export function cardFlips(card: FlipCard, settings: FlipSettings = FLIP_DEFAULTS): CardFlips {
    const entry = priceCopies(card, settings);
    const unseen = new Set(entry.flips.filter(isFlip).map(({ copy }) => copy.itemId).filter(id => card.listings.some(listing => listing.itemId === id && listing.unchecked)));
    return unseen.size ? cardFlips({ ...card, listings: card.listings.filter(({ itemId }) => !unseen.has(itemId)) }, settings) : entry;
}
function priceCopies(card: FlipCard, { costs, targets }: FlipSettings): CardFlips {
    const { resale, listings } = card, kind = kindOf(card);
    if (!resale) return { card, flips: [], best: null, limitCents: null, breakEvenCents: null, room: 0, estimated: false, daysToSell: null };
    const room = roomFor(kind, resale.sales);
    const flips = rankFlips(listings.map(listing => flip({
        copy: { itemId: listing.itemId, itemCents: listing.itemCents, shippingCents: listing.shippingCents, importCents: listing.importCents, kind, acceptsOffers: listing.acceptsOffers },
        resale,
        // Another auction's bid isn't what it will sell for, and it's gone before this copy is for sale.
        otherAsksCents: listings.filter(other => other !== listing && !other.auction).map(other => deliveredCents(other, costs)),
    }, costs, targets)));
    const cautious = saleProceeds(Math.floor(resale.cents * (1 - room)), kind, costs);
    return {
        card, flips, room,
        best: flips[0] && isFlip(flips[0]) ? flips[0] : null,
        limitCents: mostToPay(cautious.keepCents, 0, 0, costs, targets),
        breakEvenCents: mostToPay(saleProceeds(resale.cents, kind, costs).keepCents, 0, 0, costs, { ...targets, minProfitCents: 0, minReturn: 0 }),
        estimated: resale.sales < RESALE_ROOM.firmSales[kind],
        daysToSell: flips[0]?.daysToSell ?? daysToSell(resale, 0),
    };
}

/** Cards with a copy worth buying, best first. */
export function bestCards(cards: readonly CardFlips[], order: FlipOrder = "profit"): CardFlips[] {
    const byItem = new Map(cards.flatMap(entry => entry.best ? [[entry.best.copy.itemId, entry] as const] : []));
    return rankFlips([...byItem.values()].map(entry => entry.best!), order).map(best => byItem.get(best.copy.itemId)!);
}

export interface NearMiss { entry: CardFlips; cheapestCents: Cents; limitCents: Cents }

/** Cards that only cost too much today, nearest to their limit first. */
export function nearMisses(cards: readonly CardFlips[], { costs, targets }: FlipSettings = FLIP_DEFAULTS, count = 3): NearMiss[] {
    return cards.flatMap(entry => {
        const cheapest = Math.min(...entry.card.listings.map(listing => deliveredCents(listing, costs)));
        if (entry.best || entry.limitCents === null || !Number.isFinite(cheapest) || cheapest <= entry.limitCents) return [];
        if (entry.daysToSell === null || entry.daysToSell > targets.sellWithinDays) return [];
        return [{ entry, cheapestCents: cheapest, limitCents: entry.limitCents }];
    }).sort((a, b) => (a.cheapestCents - a.limitCents) / a.limitCents - (b.cheapestCents - b.limitCents) / b.limitCents).slice(0, count);
}
