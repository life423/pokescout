import { auctionStop } from "../auctions/stops.ts";
import { sellerKey } from "../db/observations.ts";
import { cardFlips, FLIP_DEFAULTS, isFlip, type FlipCard, type FlipMarket, type FlipSettings } from "../../shared/calculators/market.ts";
import { FLIP_COSTS, RESALE_ROOM } from "../../shared/calculators/costs.ts";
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
import { countBy, logStage } from "./stages.ts";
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
    /** Once this aborts no new work starts, and the search ends with what it has. */
    soon?: AbortSignal;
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
/** Every group that could hold a flip, in the order to price them: likely flips first, then the nearest few, then those only a
 * copy with no stated condition makes likely, then the rest. `first` is how many are worth pricing before anyone asks for more. */
function toPrice(groups: readonly Group[]): { order: Group[]; first: number } {
    const rows = groups.map(group => ({ group, stated: reach(group, true), unstated: reach(group, false) }));
    const by = (key: "stated" | "unstated", most: number) => rows.filter(row => row[key] !== null && row[key]! <= most).sort((a, b) => a[key]! - b[key]!).map(({ group }) => group);
    const stated = by("stated", Infinity), nearest = stated.slice(0, Math.max(NEAREST_PRICED, by("stated", SLACK).length));
    const first = new Set([...nearest, ...by("unstated", 1)]);
    return { order: [...new Set([...first, ...stated, ...by("unstated", Infinity)])], first: Math.min(first.size, PRICED_CARDS) };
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
/** The time for new work ran out. What was under way may still finish and be saved, but the answer doesn't wait for it. */
class OutOfTime extends Error {}
async function inTime<T>(work: () => Promise<T>, soon?: AbortSignal): Promise<T> {
    if (!soon) return work();
    if (soon.aborted) throw new OutOfTime();
    let stop!: () => void;
    const over = new Promise<never>((_, reject) => { stop = () => reject(new OutOfTime()); });
    soon.addEventListener("abort", stop, { once: true });
    try { return await Promise.race([work(), over]); }
    finally { soon.removeEventListener("abort", stop); }
}

type Copies = Map<ResaleKey, MatchedListing[]>;
/** What a search has found so far, kept so a later round can carry on from it. */
interface Progress {
    groups: Group[];
    order: Group[];
    priced: Map<Group, ResaleResult>;
    /** Groups whose price lookup failed, and how often. */
    failed: Map<Group, number>;
    /** Copies whose photos were checked, and how many each card has had. */
    checked: Set<string>;
    tried: Map<Group, number>;
}
/** A lookup that failed this often isn't offered again. */
const PRICE_TRIES = 2;

/** Checks every copy that could be a flip: each card's best first, so one card's bad copies can't use up the checks. When the
 * title gives no condition the seller's own listing has to, which costs no AI and often settles it. Then the photos are checked.
 * A copy in worse shape than its title says moves to the condition it's really in; one that fails is left out for good, and one
 * there was no budget or time left to check stays out of `shown` until a later round. `opens` is how many listings may be read. */
async function checkFlips({ priced, checked, tried }: Progress, target: FlipKind, opens: number, check: (group: Group, id: string) => ReturnType<typeof checkPhotos>, seller: (id: string) => Promise<ConditionCode | null>, signal?: AbortSignal, soon?: AbortSignal): Promise<{ stops: unknown[]; shown: Map<Group, Copies>; unchecked: number }> {
    const order: readonly ResaleKey[] = FLIP_CONDITIONS, opened = new Set<string>();
    let photosLeft = PHOTO_CHECKS;
    const kind = (key: ResaleKey) => target.kind === "graded" ? { kind: "graded" as const, grader: target.grader, grade: target.grade } : { kind: "raw" as const, label: key };
    const waiting = (copiesOf = (group: Group) => group.copies) => [...priced].flatMap(([group, { prices }]) => [...copiesOf(group)].flatMap(([key, matches]) => {
        const resale = prices[key];
        return !resale ? [] : cardFlips({ id: "", name: "", set: "", number: "", imageUrl: null, condition: kind(key), resale, listings: matches.map(({ listing }) => listing) }, ANY_FLIP).flips
            .filter(flip => isFlip(flip) && !checked.has(flip.copy.itemId)).map(flip => ({ group, key, id: flip.copy.itemId, stated: matches.find(({ listing }) => listing.itemId === flip.copy.itemId)!.stated, profit: flip.profitAtOfferCents ?? flip.profitCents }));
    })).sort((a, b) => b.profit - a.profit);
    /** The next few to look at, within what's left of the photo checks and listing reads. */
    const next = () => {
        const turns = new Map(tried);
        let photos = photosLeft, reads = opens - opened.size;
        return waiting().map(copy => {
            const turn = turns.get(copy.group) ?? 0;
            turns.set(copy.group, turn + 1);
            return { ...copy, turn };
        }).sort((a, b) => Number(b.stated) - Number(a.stated) || a.turn - b.turn)
            .filter(({ id, stated }) => (!stated || photos-- > 0) && (opened.has(id) || reads-- > 0)).slice(0, 4);
    };
    const drop = (copies: Copies, key: ResaleKey, id: string) => {
        const matches = copies.get(key)!, at = matches.findIndex(({ listing }) => listing.itemId === id);
        return matches.splice(at, 1)[0]!;
    };
    const put = ({ copies }: Group, key: ResaleKey, match: MatchedListing) => copies.set(key, [...copies.get(key) ?? [], { ...match, condition: key === "slab" ? null : key }]);
    const stops: unknown[] = [];
    while (!stops.length && !soon?.aborted) {
        const batch = next();
        if (!batch.length) break;
        await Promise.all(batch.map(async copy => {
            opened.add(copy.id);
            if (copy.stated) {
                photosLeft--;
                checked.add(copy.id);
                tried.set(copy.group, (tried.get(copy.group) ?? 0) + 1);
            }
            /** Undefined when the copy is no wiser for it: out of time or budget, so it stays for a later round. */
            const attempt = async <T>(work: () => Promise<T>): Promise<T | null | undefined> => {
                try { return await inTime(work, soon); }
                catch (error) {
                    signal?.throwIfAborted();
                    const stop = auctionStop(error);
                    if (stop) stops.push(error);
                    if (!stop && !(error instanceof OutOfTime)) return null;
                    checked.delete(copy.id);
                    return undefined;
                }
            };
            if (!copy.stated) {
                const said = await attempt(() => seller(copy.id));
                if (said === undefined) return;
                const match = drop(copy.group.copies, copy.key, copy.id);
                if (said && said !== "DMG") put(copy.group, said, { ...match, stated: true });
                return;
            }
            const found = await attempt(() => check(copy.group, copy.id));
            if (found === undefined) return;
            const match = drop(copy.group.copies, copy.key, copy.id);
            // Photos can lower the title's condition, never raise it.
            if (!found || found.condition === "DMG") return;
            const key = found.condition && order.indexOf(found.condition) > order.indexOf(copy.key) ? found.condition : copy.key;
            put(copy.group, key, { ...match, checked: true, listing: { ...match.listing, itemCents: found.itemCents, shippingCents: found.shippingCents ?? match.listing.shippingCents } });
        }));
    }
    const unchecked = waiting().length;
    // A copy whose condition nobody has stated or checked says nothing about what this card costs.
    const shown = new Map([...priced.keys()].map(group => [group, new Map([...group.copies].map(([key, matches]) => [key, matches.filter(({ stated }) => stated)]))] as const));
    // Each one left out shortens the queue ahead of the others, which can make another a flip.
    const unseen = () => waiting(group => shown.get(group) ?? new Map());
    for (let left = unseen(); left.length; left = unseen()) for (const { group, key, id } of left) drop(shown.get(group)!, key, id);
    return { stops, shown, unchecked };
}

/** A finished search, and how to carry on with the cards it didn't get to. */
export interface FlipSearch {
    market: FlipMarket;
    /** Each listing's seller, as the fingerprint an eBay account deletion names. Never sent to the page. */
    sellers: ReadonlyMap<string, string>;
    /** Prices the next few cards and checks the copies still waiting, without reading eBay's lists again. */
    more: (searchId: string, signal?: AbortSignal, soon?: AbortSignal) => Promise<FlipMarket>;
}

export async function startFlips(query: string, searchId: string, signal?: AbortSignal, dependencies: Partial<FlipDependencies> = {}): Promise<FlipSearch> {
    const { catalog, browse, quoteShipping, prices, photos, seller, now, creditCap, soon } = { ...LIVE, ...dependencies };
    // The AI limits of a raw search: 25 cents in all.
    const within = <T>(id: string, work: () => Promise<T>) => withShippingDestination(() => withProviderContext({ searchId: id, creditCap, feature: "flip", browseMode: "interactive-card-search" }, () => withAiUsageContext({ searchId: id, rawSearch: true }, work)));

    return within(searchId, async () => {
        const { label, target, cards, next, partial } = await catalog(query, signal);
        const wanted = byWorth(cards).slice(0, FLIP_CARDS), searchedAt = now().toISOString();
        logStage(searchId, "cards", { label, kind: target.kind, found: cards.length, searched: wanted.map(({ printings }) => `${printings[0]!.printing.name} ${printings[0]!.printing.number}`) });
        const failures: unknown[] = [], sellers = new Map<string, string>();
        let stopped = false, answered = 0;

        const eBay = createLimiter(5);
        const read = (await Promise.all(wanted.map(candidate => eBay(async () => {
            if (stopped) return [];
            signal?.throwIfAborted();
            try {
                const page = await inTime(() => browse(flipParameters(candidate, target), signal), soon);
                answered++;
                const items = page.itemSummaries ?? [], out: string[] = [], { printing } = candidate.printings[0]!;
                const matched = matchListings(items, candidate.printings, target, now(), quoteShipping, (_, reason) => { out.push(reason); });
                for (const { itemId, seller } of items) {
                    const key = sellerKey({ username: seller?.username ?? null });
                    if (key) sellers.set(itemId, key);
                }
                logStage(searchId, "listings", { card: `${printing.name} ${printing.number}`, set: printing.set, read: items.length, kept: matched.length, noCondition: matched.filter(({ stated }) => !stated).length, leftOut: countBy(out) });
                return [{ candidate, matched }];
            } catch (error) {
                signal?.throwIfAborted();
                failures.push(error);
                // A limit answers every later call the same way: finish with what's here.
                if (error instanceof OutOfTime || ebayRateLimited(error) || ebayBudgetFailure(error)) stopped = true;
                return [];
            }
        })))).flat();
        if (wanted.length && !answered) throw failures[0];
        const missing = Boolean(partial) || failures.length > 0;
        // A listing two cards' searches both claimed counts once, as the cheaper card.
        const claimed = new Set<string>();
        const groups = read.reverse().flatMap(({ candidate, matched }) => groupsOf(candidate, matched.filter(({ listing }) => !claimed.has(listing.itemId) && claimed.add(listing.itemId)))).reverse();
        const plan = toPrice(groups);
        const progress: Progress = { groups, order: plan.order, priced: new Map(), failed: new Map(), checked: new Set(), tried: new Map() };
        const { priced, failed } = progress;
        const open = () => plan.order.filter(group => !priced.has(group) && (failed.get(group) ?? 0) < PRICE_TRIES).sort((a, b) => (failed.get(a) ?? 0) - (failed.get(b) ?? 0));

        /** Prices up to `count` more cards, then checks the copies that look like flips. */
        const round = async (id: string, count: number, opens: number, signal?: AbortSignal, soon?: AbortSignal): Promise<FlipMarket> => {
            const promising = open().slice(0, count), before = priced.size, errors: unknown[] = [], pricing = createLimiter(4);
            let outOfCredits = false;
            await Promise.all(promising.map(group => pricing(async () => {
                if (outOfCredits || soon?.aborted) return;
                signal?.throwIfAborted();
                // A price that arrives after time is up still counts in the next round.
                const { printing } = group.entry, card = `${printing.name} ${printing.number} ${printing.variant}`;
                try {
                    await inTime(async () => {
                        const result = await prices(printing, target, signal);
                        priced.set(group, result);
                        logStage(id, "price", { card, copies: Object.fromEntries([...group.copies].map(([key, all]) => [key, all.length])), prices: result.prices });
                    }, soon);
                }
                catch (error) {
                    signal?.throwIfAborted();
                    if (error instanceof OutOfTime) return;
                    errors.push(error);
                    logStage(id, "price", { card, failed: error instanceof Error ? error.name : "unknown" });
                    if (error instanceof PriceResearchBudgetError) outOfCredits = true;
                    else failed.set(group, (failed.get(group) ?? 0) + 1);
                }
            })));
            if (errors.length && priced.size === before) throw errors.at(-1);

            const { stops, shown, unchecked } = await checkFlips(progress, target, opens, (group, listing) => photos(group.entry.printing, target, listing, id, signal), async listing => {
                const said = await seller(listing, signal);
                logStage(id, "seller", { itemId: listing, said });
                return said;
            }, signal, soon);
            const order: ResaleKey[] = [...FLIP_CONDITIONS, "slab"];
            const found = groups.flatMap(group => order.flatMap((key): FlipCard[] => {
                const copies = (shown.get(group) ?? group.copies).get(key)?.filter(({ stated }) => stated), { printing } = group.entry;
                if (!copies?.length) return [];
                const price = shown.has(group) ? priced.get(group) : undefined, resale = price?.prices[key] ?? null;
                // One record's photo serves every edition of the card, so without a checked one the copy's own photo is shown.
                const editions = isTwoEditionSet(printing.set), silent = resale ? cheaperUnstated(group, resale.cents) : 0;
                return [{
                    id: [printing.catalogId, printing.finish, ...printing.edition ? [printing.edition] : [], key].join("-"),
                    name: printing.name, set: printing.set, number: printing.number, imageUrl: price?.image ?? (editions ? null : printing.image) ?? copies[0]!.image,
                    condition: target.kind === "graded" ? { kind: "graded", grader: target.grader, grade: target.grade } : { kind: "raw", label: CONDITION_NAMES[key as ConditionCode] },
                    resale, ...(silent > 0 && { unstatedCopies: silent }),
                    listings: copies.map(({ listing, checked }) => checked ? listing : { ...listing, unchecked: true }),
                }];
            }));
            const left = open().length, done = shown.size, unpriced = plan.order.some(group => !priced.has(group) && failed.has(group));
            const best = found.map(card => cardFlips(card)).flatMap(({ best, limitCents }) => best ? [{ itemId: best.copy.itemId, verdict: best.verdict, limitCents, profitCents: best.profitCents, days: best.daysToSell }] : []);
            logStage(id, "answer", { ...(id !== searchId && { continues: searchId }), groups: groups.length, priced: done, notPriced: left, unchecked, flips: best });
            return { label, cards: found, searchedAt, ...(next && { next }), ...((missing || unpriced || outOfCredits || stops.length > 0) && { partial: true }),
                ...((left > 0 || unchecked > 0) && { coverage: { priced: done, cards: plan.order.length, next: Math.min(left, PRICED_CARDS), uncheckedCopies: unchecked } }) };
        };
        return {
            sellers,
            market: await round(searchId, plan.first, EBAY_SEARCH_CALL_CAP - wanted.length, signal, soon),
            more: (id, stop, late) => within(id, () => round(id, PRICED_CARDS, PHOTO_CHECKS, stop, late)),
        };
    });
}
/** Copies under the resale price whose titles don't give a condition. Any of them could be this card in this condition, but most
 * aren't: of 30 cheap ones whose sellers' own listings were read, none was Near Mint. So they're mentioned, not counted. */
function cheaperUnstated({ copies }: Group, resaleCents: number): number {
    return [...copies.values()].flat().filter(({ stated, listing }) => !stated && listing.itemCents + (listing.shippingCents ?? FLIP_COSTS.unquotedShippingCents) < resaleCents).length;
}
/** One search without the way to carry on. */
export const findFlips = async (...input: Parameters<typeof startFlips>): Promise<FlipMarket> => (await startFlips(...input)).market;
