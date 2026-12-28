import type { AuctionCard } from "./types.ts";

// "Best first" for auctions (Andrew, Dec 26 2026): the most dollars between what a copy is worth in its own
// condition and what it is likely to cost in the end, shipping included. It only orders the list and leaves none out.

/** Shipping the seller didn't state, for ordering only. The page still says "Not listed". */
const UNSTATED_SHIPPING = 5;

/** How much today's next bid says about the final one. Most bids come in the last hour, so a low bid long before it says little. */
function bidWeight(hoursLeft: number): number {
    return hoursLeft <= 1 ? 0.8 : hoursLeft <= 3 ? 0.5 : 0.2;
}

type Priced = Pick<AuctionCard, "id" | "worth" | "predicted" | "nextBid" | "shipping" | "endTime">;

/** Dollars of room, below zero when it is likely to cost more than it is worth. Null when nothing says what it is worth. */
export function auctionRoom(auction: Priced, now: number): number | null {
    if (!auction.worth) return null;
    const weight = bidWeight((Date.parse(auction.endTime) - now) / 3_600_000);
    const likely = Math.max(auction.nextBid, weight * auction.nextBid + (1 - weight) * (auction.predicted ?? auction.worth));
    return auction.worth - likely - (auction.shipping ?? UNSTATED_SHIPPING);
}

/** The next bid, with the shipping the seller states, already costs more than the copy is worth. */
export const pastWorth = ({ worth, nextBid, shipping }: Pick<AuctionCard, "worth" | "nextBid" | "shipping">) => !!worth && nextBid + (shipping ?? 0) > worth;

/** Still worth listing one condition lower at today's bid. Asked again on the page, because bids move after the search. */
export const stillLower = (auction: Priced, now: number) => (auctionRoom(auction, now) ?? 0) > 0;

export const bySoonest = (a: Pick<AuctionCard, "id" | "endTime">, b: Pick<AuctionCard, "id" | "endTime">) =>
    Date.parse(a.endTime) - Date.parse(b.endTime) || a.id.localeCompare(b.id);

/** The most room first, the soonest to end among equals, and auctions without a known worth after the rest. */
export function mostRoomFirst<T extends Priced>(auctions: readonly T[], now: number): T[] {
    return auctions.map(auction => ({ auction, room: auctionRoom(auction, now) ?? -Infinity }))
        .sort((a, b) => (a.room === b.room ? 0 : b.room - a.room) || bySoonest(a.auction, b.auction)).map(row => row.auction);
}
