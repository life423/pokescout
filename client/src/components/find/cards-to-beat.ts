// Display only: which kept copy holds each condition's spot while a search runs. Nothing here feeds a decision.
import type { RawConditionFilter } from "../../../../shared/card-search.ts";
import { isKept, type CheckedPhoto, type PricedListing } from "./search-progress-view.ts";

export const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: value % 1 ? 2 : 0 }).format(value);

/** One place to win. conditions are the photo conditions that compete for it, or null when every kept copy does. */
export interface Spot { name: string; conditions: readonly string[] | null }
/** price is the delivered total when delivered, else the listed price with shipping still unknown. */
export interface Copy { id: string; image: string; price: number; delivered: boolean; spot: number }

const NEAR_MINT: Spot = { name: "Near mint or better", conditions: ["mint", "near-mint"] };
const PLAYED: Spot[] = [{ name: "Lightly played", conditions: ["lightly-played"] }, { name: "Moderately played", conditions: ["moderately-played"] }];
const HEAVILY_PLAYED: Spot = { name: "Heavily played", conditions: ["heavily-played"] };
const DAMAGED: Spot = { name: "Damaged", conditions: ["damaged"] };
const MINT: Spot = { name: "Mint", conditions: ["mint"] }, ONLY_NEAR_MINT: Spot = { name: "Near mint", conditions: ["near-mint"] };
const SPOTS: Record<RawConditionFilter, Spot[]> = {
    any: [NEAR_MINT, ...PLAYED, HEAVILY_PLAYED, DAMAGED],
    "exclude-damaged": [NEAR_MINT, ...PLAYED, HEAVILY_PLAYED],
    "lightly-played-or-better": [NEAR_MINT, PLAYED[0]!], "moderately-played-or-better": [NEAR_MINT, ...PLAYED],
    "mint-or-near-mint": [MINT, ONLY_NEAR_MINT],
    mint: [MINT], "near-mint": [NEAR_MINT], "lightly-played": [PLAYED[0]!], "moderately-played": [PLAYED[1]!],
    "heavily-played": [HEAVILY_PLAYED], damaged: [DAMAGED],
};
/** The condition whose color and mark a spot wears, or none for a graded search. */
export const spotTone = ({ conditions }: Spot) => conditions?.at(-1);

/** The spots a search fills, best condition first. A graded search has one, named after its slab. */
export const searchSpots = (condition: string | undefined, slab?: string | null): Spot[] =>
    slab ? [{ name: slab, conditions: null }] : SPOTS[condition as RawConditionFilter] ?? SPOTS.any;

/** Names the button that opens a leader's listing. */
export const copyLabel = ({ name }: Spot, { price, delivered }: Copy) => `Open the listing: ${name}, ${money(price)}${delivered ? "" : " plus shipping"}`;

/** Kept copies whose condition is known, oldest check first. */
export function keptCopies(photos: CheckedPhoto[], listings: PricedListing[], spots: Spot[]): Copy[] {
    const priced = new Map(listings.map(listing => [listing.id, listing]));
    return photos.flatMap(photo => {
        const listing = priced.get(photo.id);
        const spot = spots.findIndex(({ conditions }) => !conditions || photo.condition !== undefined && conditions.includes(photo.condition));
        return isKept(photo) && listing && spot >= 0 ? [{ id: photo.id, image: photo.image, price: listing.price, delivered: listing.delivered, spot }] : [];
    }).reverse();
}

/** The spots that hold a copy, for a search that is over: a spot nobody won says nothing. With no copies at all, every spot. */
export function filledSpots(photos: CheckedPhoto[], listings: PricedListing[], spots: Spot[]): Spot[] {
    const held = new Set(keptCopies(photos, listings, spots).map(copy => copy.spot));
    return held.size ? spots.filter((_, index) => held.has(index)) : spots;
}

/** Each spot's copies, leader first: the search's own winner, then the cheapest. An unknown shipping cost never beats a delivered price. */
export const stackCopies = (copies: Copy[], spots: number, winner?: string | null): Copy[][] => Array.from({ length: spots }, (_, spot) =>
    copies.filter(copy => copy.spot === spot).sort((a, b) => Number(b.id === winner) - Number(a.id === winner)
        || Number(b.delivered) - Number(a.delivered) || a.price - b.price));

export interface Left { count: number; label: string }

/** True when a copy in a better condition costs less than this spot's leader, with both delivered prices known. */
export function isBeaten(stacks: Copy[][], spot: number): boolean {
    const leader = stacks[spot]?.[0];
    return Boolean(leader?.delivered) && stacks.slice(0, spot).some(([rival]) => rival?.delivered && rival.price < leader!.price);
}

/** How a leader's price and condition compare with the winner's. The gap needs two delivered prices. */
export function compare(lead: Copy, winner: Copy): { price: string; condition: string } | null {
    if (!winner.delivered || !lead.delivered) return null;
    const gap = Math.round((lead.price - winner.price) * 100) / 100;
    return { price: gap === 0 ? "Same price" : `${money(Math.abs(gap))} ${gap > 0 ? "more" : "less"}`, condition: lead.spot < winner.spot ? "better condition" : "more wear" };
}

/** What the search still has to look at: first looks at every listing, then condition checks of the copies that match.
 * Once it is choosing, nothing more gets checked, so listings it never reached are called what they are. */
export function leftToCheck({ planned, identified, matched, assessed, graded, choosing }: {
    planned: number; identified: number; matched: number; assessed: number; graded: boolean; choosing: boolean;
}): Left {
    const looks = Math.max(0, planned - identified);
    if (choosing) return { count: looks, label: looks ? "not checked" : "left to check" };
    if (looks || graded) return { count: looks, label: "still to check" };
    const count = Math.max(0, matched - assessed);
    return { count, label: count === 1 ? "condition check left" : "condition checks left" };
}
