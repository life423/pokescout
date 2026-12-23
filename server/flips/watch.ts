import { randomUUID } from "node:crypto";
import path from "node:path";
import { cardFlips, isFlip, type FlipCard, type FlipMarket } from "../../shared/calculators/market.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { NEW_QUERY } from "../../shared/flips.ts";
import { auctionStop } from "../auctions/stops.ts";
import { nextEbayReset } from "../ebay/daily-budget.ts";
import { quotedShipping } from "../ebay/listings.ts";
import { browseSearchAllowance } from "../ebay/search-budget.ts";
import { withShippingDestination } from "../ebay/shipping-destination.ts";
import { refreshBrowseUsage } from "../ebay/usage.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { createLimiter } from "../lib/concurrency.ts";
import { DATA_DIR } from "../lib/paths.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { pkmnPricesCreditsLeft } from "../lib/provider-usage.ts";
import { popularCards } from "../movers/popular.ts";
import { browsePage } from "../search/card-search.ts";
import { readDataFile } from "../storage/data-file.ts";
import { popularCandidates } from "./catalog.ts";
import { flipWatchEnabled } from "./enabled.ts";
import { matchListings, type FlipItem } from "./match.ts";
import { ANY_FLIP, findFlips, FLIP_CREDIT_CAP, mostAtGuide, PRICED_CARDS } from "./run.ts";
import { askSeller, checkPhotos } from "./photos.ts";
import { newestParameters, numberGroups, PHOTO_CHECKS, type FlipCandidate } from "./search.ts";

// Watches the fast-selling cards for new listings. A bargain on a card everyone wants sells soon after
// it's listed, so a search now and then misses it. One eBay call covers about ten cards' newest
// listings; only a card with a new copy cheap enough to flip gets the full search and photo checks.

/** Cards watched, busiest first. */
export const WATCH_CARDS = 110;
export const WATCH_EVERY_MS = 30 * 60_000;
/** eBay calls the watch may make in one eBay day, its full searches included. */
export const WATCH_DAILY_CALLS = 700;
/** The watch waits unless this share of the day's eBay calls and price credits is left for everything else. */
const KEEP_SHARE = 0.5;
const DAILY_CREDITS = 20_000;
/** eBay's data may not be shown once it's older than this. */
const SHOW_FOR_MS = 6 * 60 * 60_000;
const KEEP_HANDLED = 1_000;
const keyOf = (itemId: string, price: number) => `${itemId}@${Math.round(price * 100)}`;
/** One full search: up to 30 calls. */
const FULL_SEARCH_CALLS = 30;
/** Most listings one check opens to learn the condition; the rest wait for the next check. */
const SELLER_READS = 12;
/** Most price credits one check's full search may spend. Sales are bought once and kept, so what one check can't afford the next one can. */
const SEARCH_CREDITS = 500;
/** How close to the catalog's limit a new copy has to be before it's worth a full search. */
const NEAR_ENOUGH = 1.1;

export interface WatchState {
    version: 1;
    checkedAt: string | null;
    /** How many cards the last check covered. */
    cards: number;
    finds: { cardId: number; card: FlipCard }[];
    /** New copies already looked into, as item and price, so each is looked into once unless its price changes. */
    handled: string[];
    /** Copies whose photos or listing ruled them out. */
    failed: string[];
    /** Calls made in the eBay day that ends at `resetsAt`. */
    calls: { resetsAt: number; used: number };
}
const EMPTY: WatchState = { version: 1, checkedAt: null, cards: 0, finds: [], handled: [], failed: [], calls: { resetsAt: 0, used: 0 } };

export interface WatchStore { load(): Promise<WatchState>; save(state: WatchState): Promise<void> }
export function createWatchStore(file = path.join(DATA_DIR, "flips", "watch.json")): WatchStore {
    return {
        async load() {
            try {
                const value = JSON.parse(await readDataFile(file, "utf8")) as WatchState | null;
                return value?.version === 1 && Array.isArray(value.finds) && Array.isArray(value.handled) && Array.isArray(value.failed) && value.calls ? value : EMPTY;
            } catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT" || error instanceof SyntaxError) return EMPTY;
                throw error;
            }
        },
        async save(state) { await writeJsonAtomic(file, state); },
    };
}

export interface WatchDependencies {
    store: WatchStore;
    now: () => Date;
    /** Calls and credits left today; null when unknown. */
    ebay: () => Promise<{ limit: number; remaining: number } | null>;
    credits: () => Promise<number | null>;
    candidates: (signal?: AbortSignal) => Promise<FlipCandidate[]>;
    browse: (parameters: URLSearchParams, signal?: AbortSignal) => Promise<{ itemSummaries?: FlipItem[] }>;
    quoteShipping: (item: FlipItem) => number | null;
    find: typeof findFlips;
    photos: typeof checkPhotos;
    seller: typeof askSeller;
    /** eBay calls one search has made. */
    used: (searchId: string) => Promise<number>;
}
const LIVE: WatchDependencies = {
    store: createWatchStore(), now: () => new Date(), ebay: () => refreshBrowseUsage("buy.browse"), credits: pkmnPricesCreditsLeft,
    candidates: async signal => popularCandidates((await popularCards()).slice(0, WATCH_CARDS), undefined, signal),
    browse: browsePage, quoteShipping: item => quotedShipping(item as Parameters<typeof quotedShipping>[0]), find: findFlips, photos: checkPhotos, seller: askSeller,
    used: searchId => withProviderContext({ searchId }, async () => (await browseSearchAllowance())?.used ?? 0),
};

export type WatchResult = "checked" | "waiting";

/** One look at the newest listings. Saves what it found, and what it spent even when it fails. */
export async function checkNewListings(signal?: AbortSignal, dependencies: Partial<WatchDependencies> = {}): Promise<WatchResult> {
    const { store, now, ebay, credits, candidates, browse, quoteShipping, find, photos, seller, used } = { ...LIVE, ...dependencies };
    const saved = await store.load(), started = now();
    const calls = saved.calls.resetsAt > started.getTime() ? saved.calls : { resetsAt: nextEbayReset(started.getTime()), used: 0 };
    const [quota, creditsLeft] = await Promise.all([ebay(), credits()]);
    if (!quota || quota.remaining < quota.limit * KEEP_SHARE || creditsLeft !== null && creditsLeft < DAILY_CREDITS * KEEP_SHARE) return "waiting";
    if (calls.used + 2 * FULL_SEARCH_CALLS > WATCH_DAILY_CALLS) return "waiting";

    const scanId = randomUUID(), fullId = randomUUID();
    let state: WatchState = { ...saved, calls };
    try {
        const { cards, newest } = await withShippingDestination(() => withProviderContext({ searchId: scanId, creditCap: FLIP_CREDIT_CAP }, async () => {
            const cards = await candidates(signal), limit = createLimiter(3);
            const pages = await Promise.all(numberGroups(cards).map(group => limit(async () => {
                signal?.throwIfAborted();
                return { group, items: (await browse(newestParameters(group), signal)).itemSummaries ?? [] };
            })));
            return { cards: pages.flatMap(({ group }) => group.cards), newest: pages.flatMap(({ group, items }) => matchListings(items, group.cards.flatMap(card => card.printings), { kind: "raw" }, started, quoteShipping)
                .map(match => ({ match, card: group.cards.find(card => card.printings.some(({ printing }) => printing === match.printing))! }))) };
        }));

        // New copies the catalog's price says could be flips, best first.
        const handled = new Set(saved.handled), failed = new Set(saved.failed), promising = new Map<FlipCandidate, string[]>();
        const ratioOf = ({ match: { listing, printing }, card }: typeof newest[number], condition: ConditionCode | null) => {
            const guide = condition && card.printings.find(entry => entry.printing === printing)!.guide[condition], most = guide ? mostAtGuide(guide) : null;
            return most === null ? Infinity : (listing.itemCents + (listing.shippingCents ?? 0)) / most;
        };
        const hopeful = newest.map(row => ({ row, key: keyOf(row.match.listing.itemId, row.match.listing.itemCents / 100), ratio: ratioOf(row, row.match.condition) }))
            .filter(({ row: { match, card }, key, ratio }) => ratio <= NEAR_ENOUGH && !handled.has(key) && !failed.has(key) && (card.only?.includes(match.printing.variant) ?? true)).sort((a, b) => a.ratio - b.ratio);
        // Most titles with no condition are played cards. The seller's listing says so for one call, before any price is paid for.
        const unstated = hopeful.filter(({ row }) => !row.match.stated).slice(0, SELLER_READS), asking = createLimiter(4), ruledOut: string[] = [];
        const said = new Map(await withShippingDestination(() => withProviderContext({ searchId: scanId }, () => Promise.all(unstated.map(({ row, key }) => asking(async () => {
            signal?.throwIfAborted();
            const condition = await seller(row.match.listing.itemId, signal).catch(error => {
                signal?.throwIfAborted();
                // One listing that ended is only that listing; a spent budget ends the check.
                if (auctionStop(error)) throw error;
                return null;
            });
            if (!condition || condition === "DMG") failed.add(key);
            return [key, condition] as const;
        }))))));
        for (const { row, key } of hopeful) {
            if (!row.match.stated && !said.has(key)) continue;
            if (!row.match.stated && ratioOf(row, said.get(key)!) > NEAR_ENOUGH) ruledOut.push(key);
            else promising.set(row.card, [...promising.get(row.card) ?? [], key]);
        }
        // Earlier finds are searched again too: one that sold or changed price must not stay on the page.
        const found = new Set(saved.finds.map(({ cardId }) => cardId));
        const searched = [...new Set([...cards.filter(card => found.has(card.cardId)), ...promising.keys()])].slice(0, PRICED_CARDS);
        let finds: WatchState["finds"] = [], finished = true, photoChecks = 0;
        const looked = new Set<string>(), prices = new Map<string, number>();
        if (searched.length) {
            const market = await find(NEW_QUERY, fullId, signal, { catalog: async () => ({ label: NEW_QUERY, target: { kind: "raw" }, cards: searched }), creditCap: SEARCH_CREDITS,
                // Copies already ruled out don't get their photos checked, or paid for, again.
                browse: async (parameters, stop) => {
                    const items = ((await browse(parameters, stop)).itemSummaries ?? []).filter(item => !failed.has(keyOf(item.itemId, Number(item.price?.value))));
                    for (const item of items) prices.set(item.itemId, Number(item.price?.value));
                    return { itemSummaries: items };
                },
                photos: async (printing, target, id, ...rest) => {
                    const result = await photos(printing, target, id, ...rest), key = keyOf(id, prices.get(id)!);
                    looked.add(key);
                    photoChecks++;
                    if (!result || result.condition === "DMG") failed.add(key);
                    return result;
                },
                seller: async (id, stop) => {
                    const condition = await seller(id, stop), key = keyOf(id, prices.get(id)!);
                    if (!condition || condition === "DMG") { looked.add(key); failed.add(key); }
                    return condition;
                } });
            finished = !market.partial;
            finds = market.cards.filter(card => cardFlips(card, ANY_FLIP).flips.some(isFlip)).map(card => ({ card, cardId: searched.find(({ printings }) => printings.some(({ printing }) => card.id.startsWith(`${printing.catalogId}-`)))!.cardId }));
        }
        // Copies there was no time or photo check left for are looked into on the next check.
        const all = finished && photoChecks < PHOTO_CHECKS;
        const done = [...ruledOut, ...searched.flatMap(card => promising.get(card) ?? []).filter(key => all || looked.has(key))];
        state = { ...state, checkedAt: started.toISOString(), cards: cards.length, finds, handled: [...saved.handled, ...done].slice(-KEEP_HANDLED), failed: [...failed].slice(-KEEP_HANDLED) };
        return "checked";
    } finally {
        const made = await Promise.all([scanId, fullId].map(id => used(id).catch(() => FULL_SEARCH_CALLS)));
        await store.save({ ...state, calls: { ...calls, used: calls.used + made[0]! + made[1]! } });
    }
}

/** What the watch has found, for the page. Nothing here calls eBay. */
export async function newFlips(store: Pick<WatchStore, "load"> = LIVE.store, enabled = flipWatchEnabled(), now = Date.now()): Promise<FlipMarket> {
    const { checkedAt, cards, finds } = enabled ? await store.load() : EMPTY;
    const current = checkedAt !== null && now - Date.parse(checkedAt) < SHOW_FOR_MS;
    return { label: "new listings", cards: current ? finds.map(({ card }) => card) : [], ...(current && { watch: { checkedAt: checkedAt!, cards } }) };
}

/** Checks every 30 minutes until shutdown. A no-op unless both settings are on. */
export function startFlipWatch(signal: AbortSignal, { enabled = flipWatchEnabled(), check = checkNewListings, everyMs = WATCH_EVERY_MS, firstMs = 2 * 60_000, log = console as Pick<Console, "warn"> } = {}): void {
    if (!enabled || signal.aborted) return;
    let timer: NodeJS.Timeout;
    const schedule = (wait: number) => {
        timer = setTimeout(async () => {
            try { await check(AbortSignal.any([signal, AbortSignal.timeout(10 * 60_000)])); }
            catch (error) { if (!signal.aborted) log.warn("Flip watch: a check failed; trying again at the next one.", error instanceof Error ? error.name : ""); }
            if (!signal.aborted) schedule(everyMs);
        }, wait);
        timer.unref();
    };
    // A new version takes over spending from the old one within a minute or two.
    schedule(firstMs);
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
}
