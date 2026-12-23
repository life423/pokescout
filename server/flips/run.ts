import { auctionStop } from "../auctions/stops.ts";
import { cardFlips, FLIP_DEFAULTS, isFlip, type FlipCard, type FlipMarket, type FlipSettings } from "../../shared/calculators/market.ts";
import { RESALE_ROOM } from "../../shared/calculators/costs.ts";
import { mostToPay, saleProceeds } from "../../shared/calculators/flip.ts";
import { isTwoEditionSet } from "../../shared/catalog-photo.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { CONDITION_NAMES } from "../../shared/photo-grade.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { ebayRateLimited } from "../ebay/api.ts";
import { EBAY_SEARCH_CALL_CAP } from "../ebay/search-budget.ts";
import { ebayBudgetFailure } from "../ebay/daily-budget.ts";
import { quotedShipping } from "../ebay/listings.ts";
import { withShippingDestination } from "../ebay/shipping-destination.ts";
import { createLimiter } from "../lib/concurrency.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { PriceResearchBudgetError } from "../pricing/research-budget.ts";
import { browsePage } from "../search/card-search.ts";
import { flipCatalog } from "./catalog.ts";
import { FLIP_CONDITIONS, matchListings, type FlipItem, type FlipKind, type MatchedListing } from "./match.ts";
import { flipPrices, type ResaleKey, type ResaleResult } from "./price.ts";
import { askSeller, checkPhotos } from "./photos.ts";
import { byWorth, FLIP_CARDS, flipParameters, PHOTO_CHECKS, type FlipCandidate } from "./search.ts";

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
    photos: typeof checkPhotos;
    seller: typeof askSeller;
    now: () => Date;
    /** The most PKMNPrices credits this search may spend. */
    creditCap: number;
}
const LIVE: FlipDependencies = { catalog: flipCatalog, browse: browsePage, quoteShipping: item => quotedShipping(item as Parameters<typeof quotedShipping>[0]), prices: flipPrices, photos: checkPhotos, seller: askSeller, now: () => new Date(), creditCap: FLIP_CREDIT_CAP };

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
/** The groups to price: likely flips first, then the nearest few, then those only a copy with no stated condition makes likely. */
function toPrice(groups: readonly Group[]): Group[] {
    const rows = groups.map(group => ({ group, stated: reach(group, true), unstated: reach(group, false) }));
    const by = (key: "stated" | "unstated", most: number) => rows.filter(row => row[key] !== null && row[key]! <= most).sort((a, b) => a[key]! - b[key]!).map(({ group }) => group);
    const likely = by("stated", SLACK), nearest = by("stated", Infinity).slice(0, Math.max(NEAREST_PRICED, likely.length));
    return [...new Set([...nearest, ...by("unstated", 1)])].slice(0, PRICED_CARDS);
}
/** The most worth paying for a copy, shipping included, if the card resold at the catalog's price. */
export function mostAtGuide(guide: number): number | null {
    return mostToPay(saleProceeds(Math.floor(guide * 100 * (1 - RESALE_ROOM.firm.raw)), "raw").keepCents, 0);
}
/** The cheapest copy's delivered price against the most worth paying if the card resold at the catalog's price: under 1 is
 * likely a flip. Null when no copy could be one. The catalog has no slab prices, so slabs rank by the card's own worth. */
function reach({ entry, copies }: Group, stated: boolean): number | null {
    const ratios = [...copies].flatMap(([key, all]) => {
        const matches = all.filter(match => match.stated === stated);
        if (!matches.length) return [];
        if (key === "slab") return [1 / Math.max(1, entry.guide.NM ?? 1)];
        const guide = entry.guide[key];
        if (!guide) return [];
        const limit = mostAtGuide(guide);
        return limit === null ? [] : [Math.min(...matches.map(({ listing }) => listing.itemCents + (listing.shippingCents ?? 0))) / limit];
    });
    return ratios.length ? Math.min(...ratios) : null;
}

/** Looser than anyone's goals, so whatever the page could call a flip has had its photos checked. */
export const ANY_FLIP: FlipSettings = { ...FLIP_DEFAULTS, targets: { ...FLIP_DEFAULTS.targets, minProfitCents: 500, minReturn: .05, sellWithinDays: 180 } };
/** Checks every copy that could be a flip: each card's best first, so one card's bad copies can't use up the checks. When the
 * title gives no condition the seller's own listing has to, which costs no AI and often settles it. Then the photos are checked.
 * A copy in worse shape than its title says moves to the condition it's really in; one that fails, or that there was no
 * budget left to check, is left out. `opens` is how many listings may be read. Returns what stopped it early. */
async function checkFlips(priced: ReadonlyMap<Group, ResaleResult>, target: FlipKind, opens: number, check: (group: Group, id: string) => ReturnType<typeof checkPhotos>, seller: (id: string) => Promise<ConditionCode | null>, signal?: AbortSignal): Promise<unknown[]> {
    const order: readonly ResaleKey[] = FLIP_CONDITIONS, opened = new Set<string>(), checked = new Set<string>(), tried = new Map<Group, number>();
    const kind = (key: ResaleKey) => target.kind === "graded" ? { kind: "graded" as const, grader: target.grader, grade: target.grade } : { kind: "raw" as const, label: key };
    const waiting = () => [...priced].flatMap(([group, { prices }]) => [...group.copies].flatMap(([key, matches]) => {
        const resale = prices[key];
        return !resale ? [] : cardFlips({ id: "", name: "", set: "", number: "", imageUrl: null, condition: kind(key), resale, listings: matches.map(({ listing }) => listing) }, ANY_FLIP).flips
            .filter(flip => isFlip(flip) && !checked.has(flip.copy.itemId)).map(flip => ({ group, key, id: flip.copy.itemId, stated: matches.find(({ listing }) => listing.itemId === flip.copy.itemId)!.stated, profit: flip.profitAtOfferCents ?? flip.profitCents }));
    })).sort((a, b) => b.profit - a.profit);
    /** The next few to look at, within what's left of the photo checks and listing reads. */
    const next = () => {
        const turns = new Map(tried);
        let photos = PHOTO_CHECKS - checked.size, reads = opens - opened.size;
        return waiting().map(copy => {
            const turn = turns.get(copy.group) ?? 0;
            turns.set(copy.group, turn + 1);
            return { ...copy, turn };
        }).sort((a, b) => Number(b.stated) - Number(a.stated) || a.turn - b.turn)
            .filter(({ id, stated }) => (!stated || photos-- > 0) && (opened.has(id) || reads-- > 0)).slice(0, 4);
    };
    const drop = ({ group, key, id }: { group: Group; key: ResaleKey; id: string }) => {
        const matches = group.copies.get(key)!, at = matches.findIndex(({ listing }) => listing.itemId === id);
        return matches.splice(at, 1)[0]!;
    };
    const put = ({ copies }: Group, key: ResaleKey, match: MatchedListing) => copies.set(key, [...copies.get(key) ?? [], { ...match, condition: key === "slab" ? null : key }]);
    const stops: unknown[] = [];
    while (!stops.length) {
        const batch = next();
        if (!batch.length) break;
        await Promise.all(batch.map(async copy => {
            opened.add(copy.id);
            if (copy.stated) {
                checked.add(copy.id);
                tried.set(copy.group, (tried.get(copy.group) ?? 0) + 1);
            }
            const attempt = async <T>(work: Promise<T>): Promise<T | null> => {
                try { return await work; }
                catch (error) {
                    signal?.throwIfAborted();
                    if (auctionStop(error)) stops.push(error);
                    return null;
                }
            };
            if (!copy.stated) {
                const said = await attempt(seller(copy.id)), match = drop(copy);
                if (said && said !== "DMG") put(copy.group, said, { ...match, stated: true });
                return;
            }
            const found = await attempt(check(copy.group, copy.id)), match = drop(copy);
            // Photos can lower the title's condition, never raise it.
            if (!found || found.condition === "DMG") return;
            const key = found.condition && order.indexOf(found.condition) > order.indexOf(copy.key) ? found.condition : copy.key;
            put(copy.group, key, { ...match, checked: true, listing: { ...match.listing, itemCents: found.itemCents, shippingCents: found.shippingCents ?? match.listing.shippingCents } });
        }));
    }
    // A copy whose condition nobody has stated or checked says nothing about what this card costs.
    for (const { copies } of priced.keys()) for (const [key, matches] of copies) copies.set(key, matches.filter(({ stated }) => stated));
    // Each one left out shortens the queue ahead of the others, which can make another a flip.
    for (let left = waiting(); left.length; left = waiting()) left.forEach(drop);
    return stops;
}

export async function findFlips(query: string, searchId: string, signal?: AbortSignal, dependencies: Partial<FlipDependencies> = {}): Promise<FlipMarket> {
    const { catalog, browse, quoteShipping, prices, photos, seller, now, creditCap } = { ...LIVE, ...dependencies };
    // The AI limits of a raw search: 25 cents in all.
    return withShippingDestination(() => withProviderContext({ searchId, creditCap, browseMode: "interactive-card-search" }, () => withAiUsageContext({ searchId, rawSearch: true }, async () => {
        const { label, target, cards, next, partial } = await catalog(query, signal);
        const wanted = byWorth(cards).slice(0, FLIP_CARDS);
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

        const promising = toPrice(groups);
        const priced = new Map<Group, ResaleResult>(), pricing = createLimiter(4);
        let outOfCredits = false;
        await Promise.all(promising.map(group => pricing(async () => {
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

        const checks = await checkFlips(priced, target, EBAY_SEARCH_CALL_CAP - wanted.length, (group, id) => photos(group.entry.printing, target, id, searchId, signal), id => seller(id, signal), signal);
        failures.push(...checks);

        const order: ResaleKey[] = [...FLIP_CONDITIONS, "slab"];
        const found = groups.flatMap(group => order.flatMap((key): FlipCard[] => {
            const copies = group.copies.get(key)?.filter(({ stated }) => stated), { printing } = group.entry;
            if (!copies?.length) return [];
            const price = priced.get(group);
            // One record's photo serves every edition of the card, so without a checked one the copy's own photo is shown.
            const editions = isTwoEditionSet(printing.set);
            return [{
                id: [printing.catalogId, printing.finish, ...printing.edition ? [printing.edition] : [], key].join("-"),
                name: printing.name, set: printing.set, number: printing.number, imageUrl: price?.image ?? (editions ? null : printing.image) ?? copies[0]!.image,
                condition: target.kind === "graded" ? { kind: "graded", grader: target.grader, grade: target.grade } : { kind: "raw", label: CONDITION_NAMES[key as ConditionCode] },
                resale: price?.prices[key] ?? null,
                listings: copies.map(({ listing, checked }) => checked ? listing : { ...listing, unchecked: true }),
            }];
        }));
        return { label, cards: found, ...(next && { next }), ...((partial || failures.length > 0) && { partial: true }) };
    })));
}
