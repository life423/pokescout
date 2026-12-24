import { auctionBatch, auctionQuery, AUCTION_HOURS } from "../../shared/flips.ts";
import { AUCTION_TARGETS, FLIP_TARGETS } from "../../shared/calculators/costs.ts";
import { PRICED_CARDS, type FlipMarket } from "../../shared/calculators/market.ts";
import { EBAY_SEARCH_CALL_CAP } from "../ebay/search-budget.ts";
import { withShippingDestination } from "../ebay/shipping-destination.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { popularCards } from "../movers/popular.ts";
import { popularCandidates, vintageCards } from "./catalog.ts";
import { matchListings, type FlipItem } from "./match.ts";
import { delivered, FLIP_CREDIT_CAP, FLIP_LIVE, mostAtGuide, startFlips, type FlipDependencies, type FlipSearch } from "./run.ts";
import { logStage } from "./stages.ts";
import { endingParameters, flipParameters, flipQuery, numberGroups, readGroups, type FlipCandidate } from "./search.ts";

// Auctions of fast-selling cards that end soon and are still under what the card is worth paying. One eBay call covers
// about ten cards' auctions. The cards that have one get the usual flip search, which prices them, counts the copies
// already for sale and checks the auctions' photos. Nothing here bids: the page links to eBay with the most to bid.

/** Cards in one batch. Reading a card's catalog prices the first time each day takes about a second. */
export const AUCTION_CARDS = 44;

export interface EndingDependencies extends FlipDependencies {
    popular: () => ReturnType<typeof popularCards>;
    candidates: typeof popularCandidates;
    vintage: typeof vintageCards;
}

/** However many calls finding auctions took, this many cards can still be priced and photo-checked. Most searches find fewer. */
const LEAST_CARDS = 4;
/** Cards whose number has no total or prefix (Ancient Mew 1) can't share a search, so each gets one with its name and set. */
const OWN_SEARCHES = 4;

/** Every printing of each card. The fast-selling list names one, but its 1st Edition or reverse holo can end just as cheap. */
const allPrintings = (cards: readonly FlipCandidate[]): FlipCandidate[] => [...new Map(cards.map(({ cardId, printings }) => [cardId, { cardId, printings }])).values()];
/** The card's own auctions, with what each costs now and the catalog's price for its condition. */
function auctionsOf(card: FlipCandidate, items: readonly FlipItem[], now: Date, quoteShipping: FlipDependencies["quoteShipping"]): { guide: number; costCents: number; ends: number }[] {
    return matchListings(items, card.printings, { kind: "raw" }, now, quoteShipping, undefined, true).flatMap(({ printing, condition, listing }) => {
        const guide = condition && card.printings.find(entry => entry.printing === printing)!.guide[condition];
        return listing.auction && guide ? [{ guide, costCents: delivered(listing), ends: Date.parse(listing.auction.endsAt) }] : [];
    });
}
/** The goals each search's log compares, so real auctions show what others would let through. Only the first decides anything. */
const COMPARED = { goals: AUCTION_TARGETS, usual: FLIP_TARGETS, breakEven: { ...FLIP_TARGETS, minProfitCents: 0, minReturn: 0 } };
const isUnder = ({ guide, costCents }: { guide: number; costCents: number }, targets = AUCTION_TARGETS) => costCents <= (mostAtGuide(guide, targets) ?? -1);

export async function startEndingAuctions(query: string, searchId: string, signal?: AbortSignal, dependencies: Partial<EndingDependencies> = {}): Promise<FlipSearch> {
    const { popular = popularCards, candidates = popularCandidates, vintage = vintageCards, ...given } = dependencies;
    const { browse, quoteShipping, now, creditCap } = { ...FLIP_LIVE, ...given };
    // The photo checks take auctions in place of Buy It Now listings.
    const within = <T>(id: string, work: () => Promise<T>) => withShippingDestination(() => withProviderContext({ searchId: id, creditCap: Math.min(creditCap, FLIP_CREDIT_CAP), feature: "flip", browseMode: "interactive-card-search", listingType: "auction" }, work));

    return within(searchId, async () => {
        const fast = await popular(), started = now(), until = new Date(started.getTime() + AUCTION_HOURS * 3_600_000);
        // Each card worth a closer look needs a call for its own list and one for a photo check, so those stay unspent.
        const budget = EBAY_SEARCH_CALL_CAP - LEAST_CARDS * 2;
        let batch = auctionBatch(query) ?? 1, calls = 0, unread = 0, covered = 0, ending: { card: FlipCandidate; items: readonly FlipItem[]; ends: number }[] = [];
        // A batch with nothing worth bidding on spends little, so the search carries on while another batch fits.
        /** Fast-selling cards first, then the older sets' cards, which are only looked up once a batch gets that far. */
        let all: Parameters<typeof candidates>[0] = fast, older = false;
        for (;; batch++) {
            signal?.throwIfAborted();
            const from = (batch - 1) * AUCTION_CARDS;
            if (!older && from + AUCTION_CARDS > fast.length) {
                const have = new Set(fast.map(({ tcgplayerId }) => tcgplayerId));
                all = [...fast, ...(await vintage(undefined, signal)).filter(({ tcgplayerId }) => !have.has(tcgplayerId))];
                older = true;
            }
            const { cards: listed, missed } = await candidates(all.slice(from, from + AUCTION_CARDS), undefined, signal), cards = allPrintings(listed);
            const shared = numberGroups(cards), grouped = new Set(shared.flatMap(group => group.cards)), alone = cards.filter(card => !grouped.has(card));
            const groups = [...shared, ...alone.slice(0, OWN_SEARCHES).map(card => ({ query: flipQuery(card.printings[0]!.printing, { kind: "raw" }), cards: [card] }))];
            const read = await readGroups(groups, async group => {
                signal?.throwIfAborted();
                return (await browse(endingParameters(group, until), signal)).itemSummaries ?? [];
            }, budget - calls - groups.length);
            calls += read.calls;
            covered += cards.length;
            unread += missed + read.refused + Math.max(0, alone.length - OWN_SEARCHES);
            const found = read.pages.flatMap(({ group, page: items }) => group.cards.map(card => ({ card, items, auctions: auctionsOf(card, items, started, quoteShipping) })));
            const matched = found.flatMap(({ auctions }) => auctions);
            logStage(searchId, "auctions", { batch, matched: matched.length, under: Object.fromEntries(Object.entries(COMPARED).map(([name, targets]) => [name, matched.filter(auction => isUnder(auction, targets)).length])) });
            ending = found.flatMap(({ card, items, auctions }) => {
                const ends = auctions.filter(auction => isUnder(auction)).map(({ ends }) => ends);
                return ends.length ? [{ card, items, ends: Math.min(...ends) }] : [];
            }).sort((a, b) => a.ends - b.ends).slice(0, Math.min(PRICED_CARDS, Math.floor((EBAY_SEARCH_CALL_CAP - calls) / 2)));
            if (ending.length || older && batch * AUCTION_CARDS >= all.length || calls + read.calls > budget || given.soon?.aborted) break;
        }
        const auctions = new Map(ending.map(({ card, items }) => [String(flipParameters(card, { kind: "raw" })), items]));
        const search = await startFlips(query, searchId, signal, { ...given, auctions: true, callsMade: calls,
            catalog: async () => ({ label: "auctions ending soon", target: { kind: "raw" }, cards: ending.map(({ card }) => card), ...(unread > 0 && { partial: true }), ...((!older || batch * AUCTION_CARDS < all.length) && { next: auctionQuery(batch + 1) }) }),
            // The copies already for sale, which the auction's winner will compete with, and the auctions read above.
            // An auction that also has a Buy It Now price is in both lists, however far off its end is.
            browse: async (parameters, stop) => ({ itemSummaries: [...((await browse(parameters, stop)).itemSummaries ?? []).filter(item => !item.buyingOptions?.includes("AUCTION")), ...auctions.get(String(parameters)) ?? []] }) });
        /** The cards whose auctions were read, not only those that had one worth a closer look. */
        const whole = (market: FlipMarket): FlipMarket => ({ ...market, checked: covered });
        return { ...search, market: whole(search.market), more: (id, ...rest) => within(id, async () => whole(await search.more(id, ...rest))) };
    });
}
