import "dotenv/config";
import { randomUUID } from "node:crypto";
import { bestCards, cardFlips, FLIP_DEFAULTS, nearMisses, type FlipListing } from "../shared/calculators/market.ts";
import { AUCTION_TARGETS } from "../shared/calculators/costs.ts";
import { browseSearchAllowance } from "../server/ebay/search-budget.ts";
import { popularCandidates } from "../server/flips/catalog.ts";
import { startEndingAuctions } from "../server/flips/ending.ts";
import { findFlips } from "../server/flips/run.ts";
import { checkNewListings, newFlips } from "../server/flips/watch.ts";
import { auctionBatch, isNewQuery } from "../shared/flips.ts";
import { withProviderContext } from "../server/lib/provider-context.ts";

// One real flip search from the command line: tsx scripts/check-flips.ts "Evolving Skies".
// It spends up to 30 eBay calls and 1,000 PKMNPrices credits, and prints what it found.
// "Auctions ending soon" looks at auctions of fast-selling cards; SKIP="Muk,Raichu" leaves cards out by name.
// "New listings" makes one check of the watch instead: about 12 calls, and up to 30 more when it finds something.
const query = process.argv.slice(2).join(" ").trim();
if (!query) throw new Error("Name a set or card.");
const searchId = randomUUID(), started = Date.now();
if (isNewQuery(query)) console.log(await checkNewListings(AbortSignal.timeout(600_000)));
const market = isNewQuery(query) ? await newFlips(undefined, true) : auctionBatch(query) !== null ? (await startEndingAuctions(query, searchId, AbortSignal.timeout(180_000), { candidates: async (...input) => {
    const { cards, missed } = await popularCandidates(...input), skip = (process.env.SKIP ?? "").toLowerCase().split(",").filter(Boolean);
    return { missed, cards: cards.filter(({ printings }) => !skip.some(name => printings[0]!.printing.name.toLowerCase().includes(name.trim()))) };
} })).market : await findFlips(query, searchId, AbortSignal.timeout(180_000));
const settings = market.auctions ? { ...FLIP_DEFAULTS, targets: AUCTION_TARGETS } : FLIP_DEFAULTS;
const entries = market.cards.map(card => cardFlips(card, settings));
const cheapestCopy = (listings: FlipListing[]) => { const [first] = [...listings].sort((a, b) => a.itemCents + (a.shippingCents ?? 0) - b.itemCents - (b.shippingCents ?? 0)); return `${first!.url} "${first!.title}"`; };
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
console.log(JSON.stringify({ label: market.label, partial: Boolean(market.partial), watch: market.watch, auctions: market.cards.flatMap(card => card.listings).filter(listing => listing.auction).length, seconds: Math.round((Date.now() - started) / 1000), groups: entries.length,
    listings: market.cards.reduce((sum, card) => sum + card.listings.length, 0), priced: market.cards.filter(card => card.resale).length, ebay: await withProviderContext({ searchId }, browseSearchAllowance) }));
for (const { card, best } of bestCards(entries)) {
    const copy = card.listings.find(listing => listing.itemId === best!.copy.itemId)!;
    console.log(`${card.name} ${card.number} ${"label" in card.condition ? card.condition.label : `${card.condition.grader} ${card.condition.grade}`}: buy ${dollars(copy.itemCents)} + ${copy.shippingCents === null ? "?" : dollars(copy.shippingCents)}, resale ${dollars(card.resale!.cents)} from ${card.resale!.sales} sales, ${best!.verdict} ${copy.url} "${copy.title}"`);
}
for (const { entry: { card }, cheapestCents, limitCents } of nearMisses(entries, settings, 5)) console.log(`near miss: ${card.name} ${card.number} ${"label" in card.condition ? card.condition.label : card.condition.grade}: cheapest ${dollars(cheapestCents)}, worth up to ${dollars(limitCents)}, resale ${dollars(card.resale!.cents)} from ${card.resale!.sales} sales: ${cheapestCopy(card.listings)}`);
for (const { card, flips } of entries) for (const { copy, mostToPayCents, daysToSell } of flips) {
    const listing = card.listings.find(({ itemId }) => itemId === copy.itemId)!;
    if (listing.auction) console.log(`auction: ${card.name} ${card.number} ${"label" in card.condition ? card.condition.label : card.condition.grade}: bid ${dollars(copy.itemCents)} (${listing.auction.bids}), most ${mostToPayCents === null ? "none" : dollars(mostToPayCents)}, resale ${dollars(card.resale!.cents)} from ${card.resale!.sales} sales, sells in ${daysToSell} days, ends ${listing.auction.endsAt}, ${listing.unchecked ? "unchecked" : "checked"} ${listing.url} "${listing.title}"`);
}
