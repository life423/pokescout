import { auctionBatch, auctionQuery, AUCTION_HOURS } from "../../shared/flips.ts";
import { PRICED_CARDS, type FlipMarket } from "../../shared/calculators/market.ts";
import { EBAY_SEARCH_CALL_CAP } from "../ebay/search-budget.ts";
import { withShippingDestination } from "../ebay/shipping-destination.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { popularCards } from "../movers/popular.ts";
import { popularCandidates } from "./catalog.ts";
import { matchListings, type FlipItem } from "./match.ts";
import { FLIP_CREDIT_CAP, FLIP_LIVE, mostAtGuide, startFlips, type FlipDependencies, type FlipSearch } from "./run.ts";
import { endingParameters, flipParameters, flipQuery, numberGroups, PHOTO_CHECKS, readGroups, type FlipCandidate } from "./search.ts";

// Auctions of fast-selling cards that end soon and are still under what the card is worth paying. One eBay call covers
// about ten cards' auctions. The cards that have one get the usual flip search, which prices them, counts the copies
// already for sale and checks the auctions' photos. Nothing here bids: the page links to eBay with the most to bid.

/** Cards in one batch. Reading a card's catalog prices the first time each day takes about a second. */
export const AUCTION_CARDS = 44;

export interface EndingDependencies extends FlipDependencies {
    popular: () => ReturnType<typeof popularCards>;
    candidates: typeof popularCandidates;
}

/** Cards whose number has no total or prefix (Ancient Mew 1) can't share a search, so each gets one with its name and set. */
const OWN_SEARCHES = 4;

/** When a card's first auction under its catalog limit ends, or null when it has none. */
function firstEnd(card: FlipCandidate, items: readonly FlipItem[], now: Date, quoteShipping: FlipDependencies["quoteShipping"]): number | null {
    const ends = matchListings(items, card.printings, { kind: "raw" }, now, quoteShipping, undefined, true).flatMap(({ printing, condition, listing }) => {
        const guide = condition && card.printings.find(entry => entry.printing === printing)!.guide[condition], most = guide ? mostAtGuide(guide) : null;
        const wanted = card.only?.includes(printing.variant) ?? true;
        return wanted && listing.auction && most !== null && listing.itemCents + (listing.shippingCents ?? 0) <= most ? [Date.parse(listing.auction.endsAt)] : [];
    });
    return ends.length ? Math.min(...ends) : null;
}

export async function startEndingAuctions(query: string, searchId: string, signal?: AbortSignal, dependencies: Partial<EndingDependencies> = {}): Promise<FlipSearch> {
    const { popular = popularCards, candidates = popularCandidates, ...given } = dependencies;
    const { browse, quoteShipping, now, creditCap } = { ...FLIP_LIVE, ...given };
    // The photo checks take auctions in place of Buy It Now listings.
    const within = <T>(id: string, work: () => Promise<T>) => withShippingDestination(() => withProviderContext({ searchId: id, creditCap: Math.min(creditCap, FLIP_CREDIT_CAP), feature: "flip", browseMode: "interactive-card-search", listingType: "auction" }, work));

    return within(searchId, async () => {
        const all = await popular(), started = now(), until = new Date(started.getTime() + AUCTION_HOURS * 3_600_000);
        // What the cards' own lists and the photo checks need stays unspent.
        const budget = EBAY_SEARCH_CALL_CAP - PRICED_CARDS - PHOTO_CHECKS;
        let batch = auctionBatch(query) ?? 1, calls = 0, unread = 0, covered = 0, ending: { card: FlipCandidate; items: readonly FlipItem[]; ends: number }[] = [];
        // A batch with nothing worth bidding on spends little, so the search carries on while another batch fits.
        for (;; batch++) {
            const from = (batch - 1) * AUCTION_CARDS, { cards, missed } = await candidates(all.slice(from, from + AUCTION_CARDS), undefined, signal);
            const shared = numberGroups(cards), grouped = new Set(shared.flatMap(group => group.cards)), alone = cards.filter(card => !grouped.has(card));
            const groups = [...shared, ...alone.slice(0, OWN_SEARCHES).map(card => ({ query: flipQuery(card.printings[0]!.printing, { kind: "raw" }), cards: [card] }))];
            const read = await readGroups(groups, async group => {
                signal?.throwIfAborted();
                return (await browse(endingParameters(group, until), signal)).itemSummaries ?? [];
            }, budget - calls - groups.length);
            calls += read.calls;
            covered += cards.length;
            unread += missed + read.refused + Math.max(0, alone.length - OWN_SEARCHES);
            ending = read.pages.flatMap(({ group, page: items }) => group.cards.flatMap(card => {
                const ends = firstEnd(card, items, started, quoteShipping);
                return ends === null ? [] : [{ card, items, ends }];
            })).sort((a, b) => a.ends - b.ends).slice(0, PRICED_CARDS);
            if (ending.length || batch * AUCTION_CARDS >= all.length || calls + read.calls > budget || given.soon?.aborted) break;
        }
        const auctions = new Map(ending.map(({ card, items }) => [String(flipParameters(card, { kind: "raw" })), items]));
        const search = await startFlips(query, searchId, signal, { ...given, auctions: true, callsMade: calls,
            catalog: async () => ({ label: "auctions ending soon", target: { kind: "raw" }, cards: ending.map(({ card }) => card), ...(unread > 0 && { partial: true }), ...(batch * AUCTION_CARDS < all.length && { next: auctionQuery(batch + 1) }) }),
            // The copies already for sale, which the auction's winner will compete with, and the auctions read above.
            browse: async (parameters, stop) => ({ itemSummaries: [...(await browse(parameters, stop)).itemSummaries ?? [], ...auctions.get(String(parameters)) ?? []] }) });
        /** The cards whose auctions were read, not only those that had one worth a closer look. */
        const whole = (market: FlipMarket): FlipMarket => ({ ...market, checked: covered });
        return { ...search, market: whole(search.market), more: (id, ...rest) => within(id, async () => whole(await search.more(id, ...rest))) };
    });
}
