import type { FlipCard, FlipMarket } from "../../shared/calculators/market.ts";
import { RESALE_ROOM } from "../../shared/calculators/costs.ts";
import { mostToPay, saleProceeds } from "../../shared/calculators/flip.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { CONDITION_NAMES } from "../../shared/photo-grade.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { ebayRateLimited } from "../ebay/api.ts";
import { ebayBudgetFailure } from "../ebay/daily-budget.ts";
import { quotedShipping } from "../ebay/listings.ts";
import { EBAY_SEARCH_CALL_CAP } from "../ebay/search-budget.ts";
import { createLimiter } from "../lib/concurrency.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { PriceResearchBudgetError } from "../pricing/research-budget.ts";
import { browsePage } from "../search/card-search.ts";
import { flipCatalog } from "./catalog.ts";
import { FLIP_CONDITIONS, matchListings, type FlipItem, type MatchedListing } from "./match.ts";
import { flipPrices, type ResaleKey, type ResaleResult } from "./price.ts";
import { byWorth, flipParameters, type FlipCandidate } from "./search.ts";

// One flip search: find the cards, read what's for sale (one eBay call per card, most valuable
// first), match each listing to its exact card and condition, then price the cards that look cheap.

/** Pricing a card reads its recorded sales, up to 121 credits, so only likely flips are priced, and the nearest few whatever they cost. */
export const PRICED_CARDS = 8;
export const NEAREST_PRICED = 3;
/** The most PKMNPrices credits one flip search may spend, finding and pricing together. */
export const FLIP_CREDIT_CAP = 1_000;

export interface FlipDependencies {
    catalog: typeof flipCatalog;
    browse: (parameters: URLSearchParams, signal?: AbortSignal) => Promise<{ itemSummaries?: FlipItem[] }>;
    quoteShipping: (item: FlipItem) => number | null;
    prices: typeof flipPrices;
    now: () => Date;
}
const LIVE: FlipDependencies = { catalog: flipCatalog, browse: browsePage, quoteShipping: item => quotedShipping(item as Parameters<typeof quotedShipping>[0]), prices: flipPrices, now: () => new Date() };

/** One printing with its matched copies, grouped by condition (or under the slab). */
interface Group { candidate: FlipCandidate; entry: FlipCandidate["printings"][number]; copies: Map<ResaleKey, MatchedListing[]> }

function groupsOf(candidate: FlipCandidate, matched: readonly MatchedListing[]): Group[] {
    return candidate.printings.filter(({ printing }) => candidate.only?.includes(printing.variant) ?? true).flatMap(entry => {
        const copies = new Map<ResaleKey, MatchedListing[]>();
        for (const match of matched) if (match.printing === entry.printing) {
            const key = match.condition ?? "slab";
            copies.set(key, [...copies.get(key) ?? [], match]);
        }
        return copies.size ? [{ candidate, entry, copies }] : [];
    });
}
const SLACK = 1.25;
/** The cheapest copy's delivered price against the most worth paying if the card resold at the catalog's price: under 1 is
 * likely a flip. Null when no copy could be one. The catalog has no slab prices, so slabs rank by the card's own worth. */
function reach({ entry, copies }: Group): number | null {
    const ratios = [...copies].flatMap(([key, matches]) => {
        if (key === "slab") return [1 / Math.max(1, entry.guide.NM ?? 1)];
        const guide = entry.guide[key];
        if (!guide) return [];
        const { keepCents } = saleProceeds(Math.floor(guide * 100 * (1 - RESALE_ROOM.firm.raw)), "raw");
        const limit = mostToPay(keepCents, 0);
        return limit === null ? [] : [Math.min(...matches.map(({ listing }) => listing.itemCents + (listing.shippingCents ?? 0))) / limit];
    });
    return ratios.length ? Math.min(...ratios) : null;
}

export async function findFlips(query: string, searchId: string, signal?: AbortSignal, dependencies: Partial<FlipDependencies> = {}): Promise<FlipMarket> {
    const { catalog, browse, quoteShipping, prices, now } = { ...LIVE, ...dependencies };
    return withProviderContext({ searchId, creditCap: FLIP_CREDIT_CAP, browseMode: "interactive-card-search" }, () => withAiUsageContext({ searchId }, async () => {
        const { label, target, cards } = await catalog(query, signal);
        const wanted = byWorth(cards).slice(0, EBAY_SEARCH_CALL_CAP);
        const failures: unknown[] = [];
        let stopped = false, answered = 0;

        const eBay = createLimiter(5);
        const read = (await Promise.all(wanted.map(candidate => eBay(async () => {
            if (stopped) return [];
            signal?.throwIfAborted();
            try {
                const page = await browse(flipParameters(candidate, target), signal);
                answered++;
                return [{ candidate, matched: matchListings(page.itemSummaries ?? [], candidate.printings, target, now(), quoteShipping) }];
            } catch (error) {
                signal?.throwIfAborted();
                failures.push(error);
                // A limit answers every later call the same way: finish with what's here.
                if (ebayRateLimited(error) || ebayBudgetFailure(error)) stopped = true;
                return [];
            }
        })))).flat();
        if (wanted.length && !answered) throw failures[0];
        // A listing two cards' searches both claimed counts once, as the cheaper card.
        const claimed = new Set<string>();
        const groups = read.reverse().flatMap(({ candidate, matched }) => groupsOf(candidate, matched.filter(({ listing }) => !claimed.has(listing.itemId) && claimed.add(listing.itemId)))).reverse();

        const promising = groups.map(group => ({ group, ratio: reach(group) })).filter((row): row is { group: Group; ratio: number } => row.ratio !== null)
            .sort((a, b) => a.ratio - b.ratio).filter(({ ratio }, index) => index < NEAREST_PRICED || ratio <= SLACK).slice(0, PRICED_CARDS);
        const priced = new Map<Group, ResaleResult>(), pricing = createLimiter(4);
        let outOfCredits = false;
        await Promise.all(promising.map(({ group }) => pricing(async () => {
            if (outOfCredits) return;
            signal?.throwIfAborted();
            try { priced.set(group, await prices(group.entry.printing, target, signal)); }
            catch (error) {
                signal?.throwIfAborted();
                failures.push(error);
                if (error instanceof PriceResearchBudgetError) outOfCredits = true;
            }
        })));
        if (promising.length && !priced.size) throw failures.at(-1);

        const order: ResaleKey[] = [...FLIP_CONDITIONS, "slab"];
        const found = groups.flatMap(group => order.flatMap((key): FlipCard[] => {
            const copies = group.copies.get(key), { printing } = group.entry;
            if (!copies) return [];
            const price = priced.get(group);
            // One record's photo serves every edition of the card, so only a checked one is shown.
            const editions = group.candidate.printings.some(entry => entry.printing.edition === "first-edition");
            return [{
                id: [printing.catalogId, printing.finish, ...printing.edition ? [printing.edition] : [], key].join("-"),
                name: printing.name, set: printing.set, number: printing.number, imageUrl: price?.image ?? (editions ? null : printing.image),
                condition: target.kind === "graded" ? { kind: "graded", grader: target.grader, grade: target.grade } : { kind: "raw", label: CONDITION_NAMES[key as ConditionCode] },
                resale: price?.prices[key] ?? null,
                listings: copies.map(({ listing }) => listing),
            }];
        }));
        return { label, cards: found, ...(failures.length > 0 && { partial: true }) };
    }));
}
