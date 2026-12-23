import "dotenv/config";
import { randomUUID } from "node:crypto";
import { bestCards, cardFlips, nearMisses, type FlipListing } from "../shared/calculators/market.ts";
import { browseSearchAllowance } from "../server/ebay/search-budget.ts";
import { findFlips } from "../server/flips/run.ts";
import { checkNewListings, newFlips } from "../server/flips/watch.ts";
import { isNewQuery } from "../shared/flips.ts";
import { withProviderContext } from "../server/lib/provider-context.ts";

// One real flip search from the command line: tsx scripts/check-flips.ts "Evolving Skies".
// It spends up to 30 eBay calls and 1,000 PKMNPrices credits, and prints what it found.
// "New listings" makes one check of the watch instead: about 12 calls, and up to 30 more when it finds something.
const query = process.argv.slice(2).join(" ").trim();
if (!query) throw new Error("Name a set or card.");
const searchId = randomUUID(), started = Date.now();
if (isNewQuery(query)) console.log(await checkNewListings(AbortSignal.timeout(600_000)));
const market = isNewQuery(query) ? await newFlips(undefined, true) : await findFlips(query, searchId, AbortSignal.timeout(180_000));
const entries = market.cards.map(card => cardFlips(card));
const cheapestCopy = (listings: FlipListing[]) => { const [first] = [...listings].sort((a, b) => a.itemCents + (a.shippingCents ?? 0) - b.itemCents - (b.shippingCents ?? 0)); return `${first!.url} "${first!.title}"`; };
const dollars = (cents: number) => `$${(cents / 100).toFixed(2)}`;
console.log(JSON.stringify({ label: market.label, partial: Boolean(market.partial), watch: market.watch, seconds: Math.round((Date.now() - started) / 1000), groups: entries.length,
    listings: market.cards.reduce((sum, card) => sum + card.listings.length, 0), priced: market.cards.filter(card => card.resale).length, ebay: await withProviderContext({ searchId }, browseSearchAllowance) }));
for (const { card, best } of bestCards(entries)) {
    const copy = card.listings.find(listing => listing.itemId === best!.copy.itemId)!;
    console.log(`${card.name} ${card.number} ${"label" in card.condition ? card.condition.label : `${card.condition.grader} ${card.condition.grade}`}: buy ${dollars(copy.itemCents)} + ${copy.shippingCents === null ? "?" : dollars(copy.shippingCents)}, resale ${dollars(card.resale!.cents)} from ${card.resale!.sales} sales, ${best!.verdict} ${copy.url} "${copy.title}"`);
}
for (const { entry: { card }, cheapestCents, limitCents } of nearMisses(entries, undefined, 5)) console.log(`near miss: ${card.name} ${card.number} ${"label" in card.condition ? card.condition.label : card.condition.grade}: cheapest ${dollars(cheapestCents)}, worth up to ${dollars(limitCents)}, resale ${dollars(card.resale!.cents)} from ${card.resale!.sales} sales: ${cheapestCopy(card.listings)}`);
