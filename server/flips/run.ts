import { auctionStop } from "../auctions/stops.ts";
import { cardFlips, FLIP_DEFAULTS, isFlip, profitableListings, wantsCondition, wantsGraded, type FlipCard, type FlipMarket, type FlipSettings } from "../../shared/calculators/market.ts";
import { ebayPriceCap } from "../../shared/calculators/ceiling.ts";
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
import { bestCeiling, ceilingFor, liquidCards, peekSavedSales, type CeilingRow, type PeekSales } from "./ceiling.ts";
import { FLIP_CONDITIONS, matchListings, type FlipItem, type FlipKind, type MatchedListing } from "./match.ts";
import { flipPrices, type ResaleKey, type ResaleResult } from "./price.ts";
import { askSeller, checkPhotos } from "./photos.ts";
import { countBy, logStage } from "./stages.ts";
import { byWorth, FLIP_CARDS, flipParameters, PHOTO_CHECKS, type FlipCandidate } from "./search.ts";

// One flip search: set a buy ceiling from saved sales, ask eBay only for copies
// under that ceiling, then photo-check the copies that still clear the goals.

/** Pricing a card reads its recorded sales, up to 121 credits, so only cards with a cheap copy are priced. */
export const PRICED_CARDS = 8;
export const NEAREST_PRICED = 3;
/** The most PKMNPrices credits one flip search may spend, finding and pricing together. */
export const FLIP_CREDIT_CAP = 1_000;

export interface FlipFunnel {
    candidates: number;
    underMaxBuy: number;
    photoCheck: number;
    verified: number;
}

export interface FlipDependencies {
    catalog: typeof flipCatalog;
    browse: (parameters: URLSearchParams, signal?: AbortSignal) => Promise<{ itemSummaries?: FlipItem[] }>;
    quoteShipping: (item: FlipItem) => number | null;
    prices: typeof flipPrices;
    photos: typeof checkPhotos;
    seller: typeof askSeller;
    now: () => Date;
    creditCap: number;
    soon?: AbortSignal;
    settings?: FlipSettings;
    peek?: PeekSales;
    onProgress?: (market: FlipMarket) => void;
}
const LIVE: FlipDependencies = { catalog: flipCatalog, browse: browsePage, quoteShipping: item => quotedShipping(item as Parameters<typeof quotedShipping>[0]), prices: flipPrices, photos: checkPhotos, seller: askSeller, now: () => new Date(), creditCap: FLIP_CREDIT_CAP, peek: peekSavedSales };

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

function underCeiling(match: MatchedListing, ceilings: CeilingRow[] | undefined, settings: FlipSettings): boolean {
    const key = match.condition ?? "slab";
    if (!wantsCondition(settings.conditions, match.condition)) return false;
    const ceiling = ceilingFor(ceilings, key) ?? bestCeiling(ceilings ?? []);
    if (!ceiling?.maxBuyCents) return false;
    const delivered = match.listing.itemCents + (match.listing.shippingCents ?? settings.costs.unquotedShippingCents);
    // Saved sales set a firm ceiling. A catalog guide is only a stand-in, so the
    // break-even price is the cap until the live PokéScout value is known.
    const limit = ceiling.source === "saved" ? ceiling.maxBuyCents : ceiling.breakEvenCents ?? ceiling.maxBuyCents;
    const cap = match.listing.acceptsOffers ? ebayPriceCap(limit) : limit;
    return delivered <= cap;
}

function toPrice(groups: readonly Group[]): { order: Group[]; first: number } {
    return { order: [...groups], first: Math.min(groups.length, PRICED_CARDS) };
}

export function mostAtGuide(guide: number): number | null {
    return mostToPay(saleProceeds(Math.floor(guide * 100 * (1 - RESALE_ROOM.firm.raw)), "raw").keepCents, 0);
}

/** Looser than anyone's goals, so whatever the page could call a flip has had its photos checked. */
export const ANY_FLIP: FlipSettings = { ...FLIP_DEFAULTS, targets: { ...FLIP_DEFAULTS.targets, minProfitCents: 500, minReturn: .05, sellWithinDays: 180 } };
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
interface Progress {
    groups: Group[];
    order: Group[];
    priced: Map<Group, ResaleResult>;
    failed: Map<Group, number>;
    checked: Set<string>;
    tried: Map<Group, number>;
    ceilings: Map<number, CeilingRow[]>;
    settings: FlipSettings;
}
const PRICE_TRIES = 2;

function kindOf(target: FlipKind, key: ResaleKey) {
    return target.kind === "graded" ? { kind: "graded" as const, grader: target.grader, grade: target.grade } : { kind: "raw" as const, label: key };
}

function stillPays(group: Group, key: ResaleKey, match: MatchedListing, priced: Map<Group, ResaleResult>, settings: FlipSettings, target: FlipKind): boolean {
    const resale = priced.get(group)?.prices[key];
    if (!resale) return false;
    const card: FlipCard = { id: "", name: "", set: "", number: "", imageUrl: null, condition: kindOf(target, key), resale, listings: [match.listing] };
    return cardFlips(card, settings).best !== null;
}

async function checkFlips({ priced, checked, tried, settings }: Progress, target: FlipKind, opens: number, check: (group: Group, id: string) => ReturnType<typeof checkPhotos>, seller: (id: string) => Promise<ConditionCode | null>, signal?: AbortSignal, soon?: AbortSignal, onChecked?: () => void): Promise<{ stops: unknown[]; shown: Map<Group, Copies>; unchecked: number }> {
    const order: readonly ResaleKey[] = FLIP_CONDITIONS, opened = new Set<string>();
    let photosLeft = PHOTO_CHECKS;
    const waiting = (copiesOf = (group: Group) => group.copies) => [...priced].flatMap(([group, { prices }]) => [...copiesOf(group)].flatMap(([key, matches]) => {
        const resale = prices[key];
        return !resale ? [] : cardFlips({ id: "", name: "", set: "", number: "", imageUrl: null, condition: kindOf(target, key), resale, listings: matches.map(({ listing }) => listing) }, settings).flips
            .filter(flip => isFlip(flip) && !checked.has(flip.copy.itemId)).map(flip => ({ group, key, id: flip.copy.itemId, stated: matches.find(({ listing }) => listing.itemId === flip.copy.itemId)!.stated, profit: flip.profitAtOfferCents ?? flip.profitCents }));
    })).sort((a, b) => b.profit - a.profit);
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
                if (said && said !== "DMG" && wantsCondition(settings.conditions, said)) put(copy.group, said, { ...match, stated: true });
                return;
            }
            const found = await attempt(() => check(copy.group, copy.id));
            if (found === undefined) return;
            const match = drop(copy.group.copies, copy.key, copy.id);
            if (!found || found.condition === "DMG") return;
            const key = found.condition && order.indexOf(found.condition) > order.indexOf(copy.key) ? found.condition : copy.key;
            if (!wantsCondition(settings.conditions, key === "slab" ? null : key)) return;
            const moved = { ...match, checked: true, listing: { ...match.listing, itemCents: found.itemCents, shippingCents: found.shippingCents ?? match.listing.shippingCents } };
            // A photo downgrade is re-priced against the worse condition's ceiling before the copy can stay.
            if (!stillPays(copy.group, key, moved, priced, settings, target)) return;
            put(copy.group, key, moved);
            onChecked?.();
        }));
    }
    const unchecked = waiting().length;
    const shown = new Map([...priced.keys()].map(group => [group, new Map([...group.copies].map(([key, matches]) => [key, matches.filter(({ stated }) => stated)]))] as const));
    const unseen = () => waiting(group => shown.get(group) ?? new Map());
    for (let left = unseen(); left.length; left = unseen()) for (const { group, key, id } of left) drop(shown.get(group)!, key, id);
    return { stops, shown, unchecked };
}

export interface FlipSearch {
    market: FlipMarket;
    more: (searchId: string, signal?: AbortSignal, soon?: AbortSignal) => Promise<FlipMarket>;
}

function searchTarget(query: string, catalog: FlipKind, settings: FlipSettings): FlipKind {
    if (wantsGraded(settings.conditions)) return catalog.kind === "graded" ? catalog : { kind: "graded", grader: "PSA", grade: "10", qualifier: null };
    return catalog.kind === "graded" && settings.conditions === "all" ? catalog : { kind: "raw" };
}

export async function startFlips(query: string, searchId: string, signal?: AbortSignal, dependencies: Partial<FlipDependencies> = {}): Promise<FlipSearch> {
    const { catalog, browse, quoteShipping, prices, photos, seller, now, creditCap, soon, settings = FLIP_DEFAULTS, peek = peekSavedSales, onProgress } = { ...LIVE, ...dependencies };
    const within = <T>(id: string, work: () => Promise<T>) => withShippingDestination(() => withProviderContext({ searchId: id, creditCap, browseMode: "interactive-card-search" }, () => withAiUsageContext({ searchId: id, rawSearch: true }, work)));

    return within(searchId, async () => {
        const found = await catalog(query, signal);
        const target = searchTarget(query, found.target, settings);
        const liquid = await liquidCards(byWorth(found.cards).slice(0, FLIP_CARDS), target, settings, peek, now().toISOString().slice(0, 10));
        const wanted = liquid.cards, searchedAt = now().toISOString();
        logStage(searchId, "cards", { label: found.label, kind: target.kind, found: found.cards.length, searched: wanted.map(({ printings }) => `${printings[0]!.printing.name} ${printings[0]!.printing.number}`) });
        const failures: unknown[] = [];
        let stopped = false, answered = 0;
        const funnel = (): FlipFunnel => ({ candidates: wanted.length, underMaxBuy: 0, photoCheck: 0, verified: 0 });
        const publish = (market: FlipMarket) => onProgress?.(market);

        const eBay = createLimiter(5);
        const read = (await Promise.all(wanted.map(candidate => eBay(async () => {
            if (stopped) return [];
            signal?.throwIfAborted();
            try {
                const best = bestCeiling(liquid.ceilings.get(candidate.cardId) ?? []);
                const cap = best ? (best.source === "saved" ? best.maxBuyCents : best.breakEvenCents ?? best.maxBuyCents) : null;
                const page = await inTime(() => browse(flipParameters(candidate, target, cap), signal), soon);
                answered++;
                const items = page.itemSummaries ?? [], out: string[] = [], { printing } = candidate.printings[0]!;
                const matched = matchListings(items, candidate.printings, target, now(), quoteShipping, (_, reason) => { out.push(reason); })
                    .filter(match => {
                        if (underCeiling(match, liquid.ceilings.get(candidate.cardId), settings)) return true;
                        out.push("over the buy ceiling");
                        return false;
                    });
                logStage(searchId, "listings", { card: `${printing.name} ${printing.number}`, set: printing.set, read: items.length, kept: matched.length, noCondition: matched.filter(({ stated }) => !stated).length, leftOut: countBy(out) });
                return [{ candidate, matched }];
            } catch (error) {
                signal?.throwIfAborted();
                failures.push(error);
                if (error instanceof OutOfTime || ebayRateLimited(error) || ebayBudgetFailure(error)) stopped = true;
                return [];
            }
        })))).flat();
        if (wanted.length && !answered) throw failures[0];
        const missing = Boolean(found.partial) || failures.length > 0;
        const claimed = new Set<string>();
        const groups = read.reverse().flatMap(({ candidate, matched }) => groupsOf(candidate, matched.filter(({ listing }) => !claimed.has(listing.itemId) && claimed.add(listing.itemId)))).reverse();
        const plan = toPrice(groups);
        const progress: Progress = { groups, order: plan.order, priced: new Map(), failed: new Map(), checked: new Set(), tried: new Map(), ceilings: liquid.ceilings, settings };
        const { priced, failed } = progress;
        const open = () => plan.order.filter(group => !priced.has(group) && (failed.get(group) ?? 0) < PRICE_TRIES).sort((a, b) => (failed.get(a) ?? 0) - (failed.get(b) ?? 0));
        const underMaxBuy = groups.reduce((sum, group) => sum + [...group.copies.values()].flat().length, 0);

        const snapshot = (shown: Map<Group, Copies> | undefined, unchecked: number, stops: unknown[], outOfCredits: boolean): FlipMarket => {
            const order: ResaleKey[] = [...FLIP_CONDITIONS, "slab"];
            const cards = groups.flatMap(group => order.flatMap((key): FlipCard[] => {
                const copies = (shown?.get(group) ?? group.copies).get(key)?.filter(({ stated, checked }) => stated && checked), { printing } = group.entry;
                if (!copies?.length) return [];
                const price = priced.get(group), resale = price?.prices[key] ?? null;
                if (!resale) return [];
                const editions = isTwoEditionSet(printing.set);
                const card: FlipCard = {
                    id: [printing.catalogId, printing.finish, ...printing.edition ? [printing.edition] : [], key].join("-"),
                    name: printing.name, set: printing.set, number: printing.number, imageUrl: price?.image ?? (editions ? null : printing.image) ?? copies[0]!.image,
                    condition: target.kind === "graded" ? { kind: "graded", grader: target.grader, grade: target.grade } : { kind: "raw", label: CONDITION_NAMES[key as ConditionCode] },
                    resale, listings: copies.map(({ listing }) => listing),
                };
                const keep = profitableListings(card, settings);
                return keep.length ? [{ ...card, listings: keep }] : [];
            }));
            const left = open().length, done = priced.size, unpriced = plan.order.some(group => !priced.has(group) && failed.has(group));
            return { label: found.label, cards, searchedAt, funnel: { candidates: wanted.length, underMaxBuy, photoCheck: progress.checked.size, verified: cards.length },
                ...(found.next && { next: found.next }), ...((missing || unpriced || outOfCredits || stops.length > 0) && { partial: true }),
                ...((left > 0 || unchecked > 0) && { coverage: { priced: done, cards: plan.order.length, next: Math.min(left, PRICED_CARDS), uncheckedCopies: unchecked } }) };
        };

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
                        const saved = liquid.ceilings.get(group.candidate.cardId)?.some(row => row.source === "saved");
                        const result = saved
                            ? { prices: Object.fromEntries((liquid.ceilings.get(group.candidate.cardId) ?? []).map(row => [row.condition, { cents: row.resaleCents, source: "pokescout", sales: row.sales, windowDays: row.windowDays }])), image: group.entry.printing.image }
                            : await prices(printing, target, signal);
                        priced.set(group, result);
                        logStage(id, "price", { card, copies: Object.fromEntries([...group.copies].map(([key, all]) => [key, all.length])), prices: result.prices });
                    }, soon);
                } catch (error) {
                    signal?.throwIfAborted();
                    if (error instanceof OutOfTime) return;
                    errors.push(error);
                    logStage(id, "price", { card, failed: error instanceof Error ? error.name : "unknown" });
                    if (error instanceof PriceResearchBudgetError) outOfCredits = true;
                    else failed.set(group, (failed.get(group) ?? 0) + 1);
                }
            })));
            if (errors.length && priced.size === before) throw errors.at(-1);

            const live = snapshot(undefined, 0, [], outOfCredits);
            publish({ ...live, cards: [] });
            const { stops, shown, unchecked } = await checkFlips(progress, target, opens, (group, listing) => photos(group.entry.printing, target, listing, id, signal), async listing => {
                const said = await seller(listing, signal);
                logStage(id, "seller", { itemId: listing, said });
                return said;
            }, signal, soon, () => publish(snapshot(undefined, 0, [], outOfCredits)));
            const market = snapshot(shown, unchecked, stops, outOfCredits);
            const best = market.cards.map(card => cardFlips(card, settings)).flatMap(({ best, limitCents }) => best ? [{ itemId: best.copy.itemId, verdict: best.verdict, limitCents, profitCents: best.profitCents, days: best.daysToSell }] : []);
            logStage(id, "answer", { ...(id !== searchId && { continues: searchId }), groups: groups.length, priced: priced.size, notPriced: open().length, unchecked, flips: best });
            publish(market);
            return market;
        };
        publish({ label: found.label, cards: [], searchedAt, funnel: funnel() });
        return {
            market: await round(searchId, plan.first, EBAY_SEARCH_CALL_CAP - wanted.length, signal, soon),
            more: (id, stop, late) => within(id, () => round(id, PRICED_CARDS, PHOTO_CHECKS, stop, late)),
        };
    });
}

export const findFlips = async (...input: Parameters<typeof startFlips>): Promise<FlipMarket> => (await startFlips(...input)).market;
