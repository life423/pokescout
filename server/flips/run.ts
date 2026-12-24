import { auctionStop } from "../auctions/stops.ts";
import { sellerKey } from "../db/observations.ts";
import { cardFlips, FLIP_DEFAULTS, isFlip, PRICED_CARDS, type FlipCard, type FlipListing, type FlipMarket, type FlipSettings } from "../../shared/calculators/market.ts";
import { AUCTION_TARGETS, FLIP_COSTS, RESALE_ROOM } from "../../shared/calculators/costs.ts";
import { MAX_OFFER_DISCOUNT, meetsTargets, mostToPay, saleProceeds } from "../../shared/calculators/flip.ts";
import { FLIP_CONDITIONS, type FlipCondition } from "../../shared/flips.ts";
import { isTwoEditionSet } from "../../shared/catalog-photo.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { CONDITION_NAMES } from "../../shared/photo-grade.ts";
import type { FlipProgress } from "../../shared/flips.ts";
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
import { matchListings, type FlipItem, type FlipKind, type FlipPrinting, type MatchedListing } from "./match.ts";
import { flipPrices, type ResaleKey, type ResaleResult } from "./price.ts";
import { askSeller, checkAsPrinted, checkPhotos, type PhotoCheck } from "./photos.ts";
import { countBy, logStage } from "./stages.ts";
import { byWorth, FLIP_CARDS, flipParameters, PHOTO_CHECKS, type FlipCandidate } from "./search.ts";

// One flip search: find the cards, read what's for sale (one eBay call per card, most valuable
// first), match each listing to its exact card and condition, then price the cards that look cheap.

/** Only likely flips are priced, and the nearest few whatever they cost. */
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
    /** Look for flips among the auctions `browse` returns. Copies for sale at a fixed price only count as competition. */
    auctions: boolean;
    /** eBay calls this search made before it started here. */
    callsMade: number;
    /** Once this aborts no new work starts, and the search ends with what it has. */
    soon?: AbortSignal;
    /** The conditions to price and check first; none means any. The answer still holds every condition, so the page can change the choice without a new search. */
    conditions?: readonly FlipCondition[];
    onProgress?: OnProgress;
}
export type OnProgress = (progress: FlipProgress) => void;
export const FLIP_LIVE: FlipDependencies = { catalog: flipCatalog, browse: browsePage, quoteShipping: item => quotedShipping(item as Parameters<typeof quotedShipping>[0]), prices: flipPrices, photos: checkAsPrinted, seller: askSeller, now: () => new Date(), creditCap: FLIP_CREDIT_CAP, auctions: false, callsMade: 0 };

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
/** A card's conditions in the order the page lists them. */
const CARD_ORDER: readonly ResaleKey[] = [...FLIP_CONDITIONS, "slab"];
/** One record's photo serves every edition of the card, so for those sets a copy's own photo is shown. */
const pictureOf = (printing: FlipCandidate["printings"][number]["printing"], copies: readonly MatchedListing[]): string | null =>
    (isTwoEditionSet(printing.set) ? null : printing.image) ?? copies[0]?.image ?? null;
/** Up to the furthest over its limit that an offer can still bring a copy down. */
const SLACK = 1 / (1 - MAX_OFFER_DISCOUNT);
/** Every group that could hold a flip, in the order to price them: likely flips first, then the nearest few, then those only a
 * copy with no stated condition makes likely, then the rest. `first` is how many are worth pricing before anyone asks for more.
 * Only copies in the `wanted` conditions count, and those whose title gives none, since they could be in any. */
function toPrice(groups: readonly Group[], wanted: readonly FlipCondition[] = []): { order: Group[]; first: number } {
    const rows = groups.map(group => ({ group, stated: reach(group, true, wanted), unstated: reach(group, false, wanted) }));
    const by = (key: "stated" | "unstated", most: number) => rows.filter(row => row[key] !== null && row[key]! <= most).sort((a, b) => a[key]! - b[key]!).map(({ group }) => group);
    const stated = by("stated", Infinity), nearest = stated.slice(0, Math.max(NEAREST_PRICED, by("stated", SLACK).length));
    const first = new Set([...nearest, ...by("unstated", 1)]);
    return { order: [...new Set([...first, ...stated, ...by("unstated", Infinity)])], first: Math.min(first.size, PRICED_CARDS) };
}
const endOf = ({ listing }: MatchedListing) => Date.parse(listing.auction?.endsAt ?? "");
/** The same for auctions: the cards with one still under the catalog's limit, soonest to end first. */
function toPriceAuctions(groups: readonly Group[], wanted: readonly FlipCondition[] = []): { order: Group[]; first: number } {
    const rows = groups.flatMap(group => {
        const copies = new Map([...group.copies].map(([key, matches]) => [key, matches.filter(({ listing }) => listing.auction)]));
        const near = [true, false].some(stated => (reach({ ...group, copies }, stated, wanted, AUCTION_TARGETS) ?? Infinity) <= 1);
        return near ? [{ group, ends: Math.min(...[...copies.values()].flat().map(endOf)) }] : [];
    }).sort((a, b) => a.ends - b.ends);
    return { order: rows.map(({ group }) => group), first: Math.min(rows.length, PRICED_CARDS) };
}
/** What a copy costs to get here, with the usual guess when its shipping isn't quoted. */
export const delivered = ({ itemCents, shippingCents }: FlipListing) => itemCents + (shippingCents ?? FLIP_COSTS.unquotedShippingCents);
/** The most worth paying for a copy, shipping included, if the card resold at the catalog's price. */
export function mostAtGuide(guide: number, targets = FLIP_DEFAULTS.targets): number | null {
    return mostToPay(saleProceeds(Math.floor(guide * 100 * (1 - RESALE_ROOM.firm.raw)), "raw").keepCents, 0, 0, FLIP_COSTS, targets);
}
const isWanted = (key: ResaleKey, wanted: readonly FlipCondition[]) => !wanted.length || key === "slab" || (wanted as readonly ResaleKey[]).includes(key);
/** The cheapest copy's delivered price against the most worth paying if the card resold at the catalog's price: under 1 is
 * likely a flip. Null when no copy could be one. The catalog has no slab prices, so slabs rank by the card's own worth. */
function reach({ entry, copies }: Group, stated: boolean, wanted: readonly FlipCondition[], targets = FLIP_DEFAULTS.targets): number | null {
    const ratios = [...copies].flatMap(([key, all]) => {
        const matches = all.filter(match => match.stated === stated);
        if (!matches.length) return [];
        if (key === "slab") return [1 / Math.max(1, entry.guide.NM ?? 1)];
        if (stated && !isWanted(key, wanted)) return [];
        // A copy with no stated condition is held as Near Mint; at best it's in the best condition asked for.
        const guide = entry.guide[stated ? key : wanted[0] ?? key];
        if (!guide) return [];
        const limit = mostAtGuide(guide, targets);
        return limit === null ? [] : [Math.min(...matches.map(({ listing }) => delivered(listing))) / limit];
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
/** The copies of each priced card that may be shown: a would-be flip only once its photos passed. */
type Shown = ReadonlyMap<Group, Copies>;
interface CheckState { underLimit: number; toCheck: number; checked: number; /** A card being checked. */ now?: Group; shown: () => Shown }
/** What a search has found so far, kept so a later round can carry on from it. */
interface Findings {
    priced: Map<Group, ResaleResult>;
    /** Groups whose price lookup failed, and how often. */
    failed: Map<Group, number>;
    /** Copies whose photos were checked, and how many each card has had. */
    checked: Set<string>;
    tried: Map<Group, number>;
    /** Only auctions can be flips. */
    auctions: boolean;
}
/** A lookup that failed this often isn't offered again. */
const PRICE_TRIES = 2;

/** Checks every copy that could be a flip: each card's best first, so one card's bad copies can't use up the checks. When the
 * title gives no condition the seller's own listing has to, which costs no AI and often settles it. Then the photos are checked.
 * A copy in worse shape than its title says moves to the condition it's really in; one that fails is left out for good, and one
 * there was no budget or time left to check stays out of `shown` until a later round. `opens` is how many listings may be read.
 * `onCheck` hears of each check as it starts and ends, with what could be shown by then. */
async function checkFlips({ priced, checked, tried, auctions }: Findings, wanted: readonly FlipCondition[], target: FlipKind, opens: number, check: (group: Group, id: string) => Promise<(PhotoCheck & { /** The card the photos show it to be, already priced. */ group?: Group }) | null>, seller: (id: string) => Promise<ConditionCode | null>, onCheck: (state: CheckState) => void, signal?: AbortSignal, soon?: AbortSignal): Promise<{ stops: unknown[]; shown: Shown; unchecked: { key: ResaleKey; stated: boolean }[] }> {
    const order: readonly ResaleKey[] = FLIP_CONDITIONS, opened = new Set<string>();
    let photosLeft = PHOTO_CHECKS, looked = 0;
    const kind = (key: ResaleKey) => target.kind === "graded" ? { kind: "graded" as const, grader: target.grader, grade: target.grade } : { kind: "raw" as const, label: key };
    /** Checks under way, and whose they are. */
    const busy = new Map<string, Group>();
    const waiting = (copiesOf = (group: Group) => group.copies, unsettled = false) => [...priced].flatMap(([group, { prices }]) => [...copiesOf(group)].flatMap(([key, matches]) => {
        const resale = prices[key];
        const copyOf = (id: string) => matches.find(({ listing }) => listing.itemId === id)!;
        return !resale ? [] : cardFlips({ id: "", name: "", set: "", number: "", imageUrl: null, condition: kind(key), resale, listings: matches.map(({ listing }) => listing) }, ANY_FLIP).flips
            .filter(flip => isFlip(flip) && (!checked.has(flip.copy.itemId) || unsettled && busy.has(flip.copy.itemId)) && (!auctions || copyOf(flip.copy.itemId).listing.auction)).map(flip => ({ group, key, id: flip.copy.itemId, stated: copyOf(flip.copy.itemId).stated,
                firm: auctions || meetsTargets(flip.cautiousSale.keepCents, flip.purchase.totalCents, FLIP_DEFAULTS.targets),
                // A low bid early on says little about the profit, so auctions go by which ends first.
                first: auctions ? -endOf(copyOf(flip.copy.itemId)) : flip.profitAtOfferCents ?? flip.profitCents }));
    })).sort((a, b) => b.first - a.first);
    /** Those worth a look for this choice of conditions. */
    const due = () => waiting().filter(({ key, stated }) => !stated || isWanted(key, wanted));
    /** The next few to look at, within what's left of the photo checks and listing reads. Copies worth their asking price come
     * before those that need a seller to say yes to less. */
    const next = () => {
        const turns = new Map(tried);
        let photos = photosLeft, reads = opens - opened.size;
        return due().map(copy => {
            const turn = turns.get(copy.group) ?? 0;
            turns.set(copy.group, turn + 1);
            return { ...copy, turn };
        }).sort((a, b) => Number(b.stated) - Number(a.stated) || Number(b.firm) - Number(a.firm) || a.turn - b.turn)
            .filter(({ id, stated }) => (!stated || photos-- > 0) && (opened.has(id) || reads-- > 0)).slice(0, 4);
    };
    const drop = (copies: Copies, key: ResaleKey, id: string) => {
        const matches = copies.get(key)!, at = matches.findIndex(({ listing }) => listing.itemId === id);
        return matches.splice(at, 1)[0]!;
    };
    const put = ({ copies }: Group, key: ResaleKey, match: MatchedListing) => copies.set(key, [...copies.get(key) ?? [], { ...match, condition: key === "slab" ? null : key }]);
    const shown = (): Map<Group, Copies> => {
        // A copy whose condition nobody has stated or checked says nothing about what this card costs.
        const copies = new Map([...priced.keys()].map(group => [group, new Map([...group.copies].map(([key, matches]) => [key, matches.filter(({ stated }) => stated)]))] as const));
        // Each one left out shortens the queue ahead of the others, which can make another a flip.
        const unseen = () => waiting(group => copies.get(group) ?? new Map(), true);
        for (let left = unseen(); left.length; left = unseen()) for (const { group, key, id } of left) drop(copies.get(group)!, key, id);
        return copies;
    };
    const report = () => {
        const started = PHOTO_CHECKS - photosLeft, underLimit = started + due().filter(({ stated }) => stated).length;
        onCheck({ underLimit, toCheck: Math.min(underLimit, PHOTO_CHECKS), checked: looked, now: busy.values().next().value, shown });
    };
    const stops: unknown[] = [];
    report();
    while (!stops.length && !soon?.aborted) {
        const batch = next();
        if (!batch.length) break;
        for (const { id, group, stated } of batch) {
            opened.add(id);
            busy.set(id, group);
            if (!stated) continue;
            photosLeft--;
            checked.add(id);
            tried.set(group, (tried.get(group) ?? 0) + 1);
        }
        report();
        await Promise.all(batch.map(async copy => {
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
            put(found.group ?? copy.group, key, { ...match, ...(found.group && { printing: found.group.entry.printing }), checked: true, listing: { ...match.listing, itemCents: found.itemCents, shippingCents: found.shippingCents ?? match.listing.shippingCents } });
        }).map(async (settling, index) => {
            await settling;
            const { id, stated } = batch[index]!;
            busy.delete(id);
            if (stated) looked++;
            report();
        }));
    }
    return { stops, shown: shown(), unchecked: waiting() };
}

/** A finished search, and how to carry on with the cards it didn't get to. */
export interface FlipSearch {
    market: FlipMarket;
    /** Each listing's seller, as the fingerprint an eBay account deletion names. Never sent to the page. */
    sellers: ReadonlyMap<string, string>;
    /** Prices the next few cards and checks the copies still waiting, reading only the eBay lists there was no time for. */
    more: (searchId: string, signal?: AbortSignal, soon?: AbortSignal, onProgress?: OnProgress, conditions?: readonly FlipCondition[]) => Promise<FlipMarket>;
}

export async function startFlips(query: string, searchId: string, signal?: AbortSignal, dependencies: Partial<FlipDependencies> = {}): Promise<FlipSearch> {
    const { catalog, browse, quoteShipping, prices, photos, seller, now, creditCap, auctions, callsMade, soon, onProgress, conditions = [] } = { ...FLIP_LIVE, ...dependencies };
    // The AI limits of a raw search: 25 cents in all.
    const within = <T>(id: string, work: () => Promise<T>) => withShippingDestination(() => withProviderContext({ searchId: id, creditCap, feature: "flip", browseMode: "interactive-card-search" }, () => withAiUsageContext({ searchId: id, rawSearch: true }, work)));

    return within(searchId, async () => {
        const progress: FlipProgress = { stage: "listings", cards: 0, read: 0, listings: 0, toPrice: 0, priced: 0, underLimit: 0, toCheck: 0, checked: 0, now: null, flips: [] };
        /** Says where the search is. Whoever listens can't slow it down or break it. */
        const tell = (listen: OnProgress | undefined, change: Partial<FlipProgress>) => {
            Object.assign(progress, change);
            try { listen?.({ ...progress }); } catch { /* The page went away. */ }
        };
        tell(onProgress, {});
        const { label, target, cards, next, partial } = await catalog(query, signal);
        const wanted = byWorth(cards).slice(0, FLIP_CARDS), searchedAt = now().toISOString();
        logStage(searchId, "cards", { label, kind: target.kind, found: cards.length, searched: wanted.map(({ printings }) => `${printings[0]!.printing.name} ${printings[0]!.printing.number}`) });
        const lists = new Map<FlipCandidate, MatchedListing[]>(), failures: unknown[] = [], sellers = new Map<string, string>();
        /** Cards whose listings there was no time left to read. */
        let unread = wanted;

        /** Reads what's for sale of every card not read yet, one eBay call each. */
        const readListings = async (id: string, signal?: AbortSignal, soon?: AbortSignal, listen?: OnProgress) => {
            const late: FlipCandidate[] = [], eBay = createLimiter(5);
            let stopped = false;
            tell(listen, { cards: wanted.length });
            await Promise.all(unread.map(candidate => eBay(async () => {
                if (stopped) return;
                signal?.throwIfAborted();
                if (soon?.aborted) { late.push(candidate); return; }
                const { printing } = candidate.printings[0]!;
                try {
                    const page = await inTime(() => browse(flipParameters(candidate, target), signal), soon);
                    const items = page.itemSummaries ?? [], out: string[] = [];
                    const matched = matchListings(items, candidate.printings, target, now(), quoteShipping, (_, reason) => { out.push(reason); }, auctions);
                    for (const { itemId, seller } of items) {
                        const key = sellerKey({ username: seller?.username ?? null });
                        if (key) sellers.set(itemId, key);
                    }
                    lists.set(candidate, matched);
                    logStage(id, "listings", { card: `${printing.name} ${printing.number}`, set: printing.set, read: items.length, kept: matched.length, noCondition: matched.filter(({ stated }) => !stated).length, leftOut: countBy(out) });
                    tell(listen, { read: lists.size, listings: progress.listings + items.length, now: { name: printing.name, imageUrl: pictureOf(printing, matched) } });
                } catch (error) {
                    signal?.throwIfAborted();
                    if (error instanceof OutOfTime) { late.push(candidate); return; }
                    failures.push(error);
                    // A limit answers every later call the same way: finish with what's here.
                    if (ebayRateLimited(error) || ebayBudgetFailure(error)) stopped = true;
                }
            })));
            unread = late;
        };
        await readListings(searchId, signal, soon, onProgress);
        if (wanted.length && !lists.size) throw failures[0] ?? new OutOfTime();
        let groups: Group[] = [];
        const inOrder = (wanted?: readonly FlipCondition[]) => (auctions ? toPriceAuctions : toPrice)(groups, wanted);
        let plan = inOrder();
        /** The conditions each card's copies could be in, told before any copy moves to the one its photos show. */
        let could = new Map<Group, FlipCondition[]>();
        const findings: Findings = { priced: new Map(), failed: new Map(), checked: new Set(), tried: new Map(), auctions };
        const { priced, failed } = findings;
        const arrange = () => {
            // A listing two cards' searches both claimed counts once, as the cheaper card.
            const claimed = new Set<string>();
            groups = wanted.filter(candidate => lists.has(candidate)).reverse().flatMap(candidate => groupsOf(candidate, lists.get(candidate)!.filter(({ listing }) => !claimed.has(listing.itemId) && claimed.add(listing.itemId)))).reverse();
            plan = inOrder();
            could = new Map(plan.order.map(group => [group, FLIP_CONDITIONS.filter(code => [...group.copies].some(([key, matches]) => key !== "slab" && matches.some(({ stated }) => !stated || key === code)))]));
        };
        arrange();
        const open = (order: readonly Group[] = plan.order) => order.filter(group => !priced.has(group) && (failed.get(group) ?? 0) < PRICE_TRIES).sort((a, b) => (failed.get(a) ?? 0) - (failed.get(b) ?? 0));
        /** The cards with something for sale, as the page shows them. */
        const cardsFrom = (shown: Shown): FlipCard[] => groups.flatMap(group => CARD_ORDER.flatMap((key): FlipCard[] => {
            const copies = (shown.get(group) ?? group.copies).get(key)?.filter(({ stated }) => stated), { printing } = group.entry;
            if (!copies?.length) return [];
            const price = shown.has(group) ? priced.get(group) : undefined, resale = price?.prices[key] ?? null;
            const silent = resale ? cheaperUnstated(group, resale.cents) : 0;
            return [{
                id: [printing.catalogId, printing.finish, ...printing.edition ? [printing.edition] : [], key].join("-"),
                name: printing.name, set: printing.set, number: printing.number, imageUrl: price?.image ?? pictureOf(printing, copies),
                condition: target.kind === "graded" ? { kind: "graded", grader: target.grader, grade: target.grade } : { kind: "raw", label: CONDITION_NAMES[key as ConditionCode] },
                resale, ...(silent > 0 && { unstatedCopies: silent }),
                listings: copies.map(({ listing, checked }) => checked ? listing : { ...listing, unchecked: true }),
            }];
        }));

        const pictured = ({ candidate, entry: { printing } }: Group) => ({ name: printing.name, imageUrl: pictureOf(printing, lists.get(candidate) ?? []) });

        /** The priced group of a card that only a copy's photos brought up. */
        const groupFor = async (id: string, entry: FlipPrinting, signal?: AbortSignal): Promise<Group> => {
            const mine = ({ entry: { printing } }: Group) => printing.catalogId === entry.printing.catalogId && printing.variant === entry.printing.variant;
            const known = groups.find(mine), price = known && priced.has(known) ? null : await prices(entry.printing, target, signal);
            // Another copy may have brought it up meanwhile.
            let group = known ?? groups.find(mine);
            if (!group) {
                const candidate: FlipCandidate = { cardId: entry.printing.cardId, printings: [entry] };
                groups.push(group = { candidate, entry, copies: new Map() });
            }
            if (price && !priced.has(group)) {
                priced.set(group, price);
                logStage(id, "price", { card: `${entry.printing.name} ${entry.printing.number} ${entry.printing.set}`, foundIn: "photos", prices: price.prices });
            }
            return group;
        };

        /** Prices up to `count` more cards, then checks the copies that look like flips. */
        const round = async (id: string, wanted: readonly FlipCondition[], count: number, opens: number, signal?: AbortSignal, soon?: AbortSignal, listen?: OnProgress): Promise<FlipMarket> => {
            // With a choice made, only its cards are priced: the likeliest first, then any others the page counts as left.
            const asked = wanted.length ? new Set([...inOrder(wanted).order, ...plan.order].filter(group => { const codes = could.get(group); return codes && (!codes.length || codes.some(code => wanted.includes(code))); })) : plan.order;
            const promising = open([...asked]).slice(0, count);
            let settled = 0;
            const priceState = (now?: Group) => tell(listen, { stage: "prices", toPrice: promising.length, priced: settled, underLimit: 0, toCheck: 0, checked: 0, ...(now && { now: pictured(now) }) });
            priceState(promising[0]);
            const before = priced.size, errors: unknown[] = [], pricing = createLimiter(4);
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
                settled++;
                priceState(group);
            })));
            if (errors.length && priced.size === before) throw errors.at(-1);

            const { stops, shown, unchecked } = await checkFlips(findings, wanted, target, opens, async (group, listing) => {
                const found = await photos(group.entry.printing, target, listing, id, signal);
                return found?.printing ? { ...found, group: await groupFor(id, found.printing, signal) } : found;
            }, async listing => {
                const said = await seller(listing, signal);
                logStage(id, "seller", { itemId: listing, said });
                return said;
            }, ({ shown, now, ...counts }) => tell(listen, { stage: "photos", ...counts, ...(now && { now: pictured(now) }), flips: cardsFrom(shown()).filter(card => cardFlips(card, ANY_FLIP).best) }), signal, soon);
            const found = cardsFrom(shown);
            const waiting = new Set(open()), left = waiting.size, done = plan.order.filter(group => shown.has(group)).length, unpriced = plan.order.some(group => !priced.has(group) && failed.has(group));
            const best = found.map(card => cardFlips(card)).flatMap(({ best, limitCents }) => best ? [{ itemId: best.copy.itemId, verdict: best.verdict, limitCents, profitCents: best.profitCents, days: best.daysToSell }] : []);
            logStage(id, "answer", { ...(id !== searchId && { continues: searchId }), groups: groups.length, priced: done, notPriced: left, unchecked: unchecked.length, ...(wanted.length && { conditions: wanted }), flips: best });
            return { label, cards: found, searchedAt, checked: lists.size, ...(auctions && { auctions }), ...(next && { next }), ...((partial || failures.length > 0 || unread.length > 0 || unpriced || outOfCredits || stops.length > 0) && { partial: true }),
                ...((left > 0 || unchecked.length > 0) && { coverage: {
                    priced: done, cards: plan.order.length, next: Math.min(left, PRICED_CARDS), uncheckedCopies: unchecked.length,
                    byCard: plan.order.map(group => ({ conditions: could.get(group)!, state: priced.has(group) ? "priced" as const : waiting.has(group) ? "open" as const : "failed" as const })),
                    uncheckedIn: unchecked.map(({ key, stated }) => stated && key !== "slab" ? key as FlipCondition : null),
                } }) };
        };
        return {
            sellers,
            market: await round(searchId, conditions, inOrder(conditions).first, EBAY_SEARCH_CALL_CAP - callsMade - wanted.length, signal, soon, onProgress),
            more: (id, stop, late, listen, conditions = []) => within(id, async () => {
                const reads = unread.length;
                if (reads) {
                    await readListings(id, stop, late, listen);
                    // Pricing never starts with lists still to read, so the cards can be put in order again.
                    arrange();
                }
                return round(id, conditions, PRICED_CARDS, Math.min(PHOTO_CHECKS, EBAY_SEARCH_CALL_CAP - reads), stop, late, listen);
            }),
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
