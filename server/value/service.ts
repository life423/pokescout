import { digest, observe, printing as projectPrinting } from "../db/observations.ts";
import { finishesOf, priceVariants, variantFor } from "../pricing/printing-variants.ts";
export { finishesOf, variantFor };
import { titleEdition } from "./printing.ts";
import { justTcgSource, quoteDayObservation, soldSummaries } from "./sold.ts";
import { currentPrices, onePrice } from "./one-price.ts";
import { replayMode } from "../lib/dev-replay.ts";
import { requireSpendingLease } from "../lib/spending-lease.ts";
import { randomUUID } from "node:crypto";
import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { withPriceResearchSignal } from "../pricing/research-budget.ts";
import { pkmnPricesCreditsLeft } from "../lib/provider-usage.ts";
import { getProviderContext, withProviderContext, type CreditFeature } from "../lib/provider-context.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { catalogEdition, pkmnCatalogImage, printedCatalogName, resolvePkmnPricesCatalog, sameSet } from "../search/catalog/pkmnprices-catalog.ts";
import { labelCatalogPhoto, photoForPrinting, type PhotoLabel } from "../search/catalog/catalog-photo-edition.ts";
import { tcgdexImageLookup, type BackupLookup } from "../movers/tcgdex-images.ts";
import { logWrongEdition, type LogWrongEdition } from "../search/catalog/wrong-edition-log.ts";
import { resolveCatalog, type CatalogResolution } from "../search/catalog/catalog.ts";
import { sameCatalogName } from "../identity/catalog-name.ts";
import { createSearchPlanner } from "../search/plan.ts";
import { planSearch, requestedYear, SearchInterpretationError } from "../search/interpret.ts";
import { SearchInputError } from "../search/card-search.ts";
import { matchesDatedCard, matchesDatedOption, matchesRequest, numberedPromo, priceQuery, valueCatalog } from "./dated-catalog.ts";
import { POKEMON_NAMES, tidyCardText } from "../../shared/card-text.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";
import type { ListedCard } from "../../shared/movers/types.ts";
import type { CardPrices, CardPrinting, CardValue, CheckedSale, ConditionEstimate, ConditionPrice, DailyPrice, DailyVolume, DropReason, SoldSale, ValueTarget } from "../../shared/market-value.ts";
import { CONDITION_CODES, valueConditionForFilter } from "../../shared/photo-grade.ts";
import { checkSales, needsRead, needsOriginalPhoto, mostlyReprints, ORIGINALS_FOR_MARKET } from "./clean.ts";
import { finalQuote, type QuoteProjection } from "./final-quote.ts";
import { rememberEstimateSales } from "./flow-quote.ts";
import { READ_BATCH, readTitles } from "./condition.ts";
import { readRecords, type SaleRecord } from "./sale-records.ts";
import { estimateValue } from "./estimate.ts";
import { nearbyDays, pokescoutPrice, pokescoutPriceInOrder } from "../../shared/pokescout-price.ts";
import { salesToPrice } from "../../shared/sale-price.ts";
import { isModernSet, setsAgree } from "../../shared/sets.ts";
import { closedDayEstimate, dayObservation, daySeries, readDays } from "./daily-estimate.ts";
import { loadConditionHistory, loadVolume, parseConditionPrices, VOLUME_PERIODS, volumeReads, volumeRowsPerDay } from "./market-data.ts";
import { createSeriesStore, seriesRows, seriesStore } from "./series-store.ts";
import { createSalesStore, salesStore } from "./sales-store.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";

// One card's value from its exact printing and a grade or condition. Usable on any card in the
// app (a catalog pick, a search result) and after a photo scan.

type Json = Record<string, any>;
const object = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
type Finish = CardPrinting["finish"];

export class ValueInputError extends Error {}

/** Whether this finish also has a separately priced 1st Edition (Shadowless records do). */
export function hasFirstEdition(detail: unknown, finish: Finish): boolean {
    return variantFor(detail, finish, true) !== null && variantFor(detail, finish) !== null && variantFor(detail, finish, true) !== variantFor(detail, finish);
}
export function printingFrom(detail: unknown, finish: Finish, firstEdition = false): CardPrinting {
    if (!object(detail) || !Number.isSafeInteger(detail.id) || typeof detail.name !== "string" || !object(detail.set) || typeof detail.set.name !== "string")
        throw new ValueInputError("That card is not in the price catalog.");
    const variant = variantFor(detail, finish, firstEdition);
    if (!variant) throw new ValueInputError(firstEdition ? "That card has no 1st Edition prices." : "That card has no prices in this finish.");
    const local = String(detail.number ?? "").replace(/^0+(?=\d)/, ""), total = detail.total_set_number ? String(detail.total_set_number) : "";
    return { catalogId: `pkmnprices-${detail.id}`, cardId: detail.id, name: detail.name, number: total ? `${local}/${total}` : local, set: detail.set.name,
        finish, edition: firstEdition || titleEdition(variant) === "first-edition" ? "first-edition" : catalogEdition(detail.set.name) ?? null, variant, image: pkmnCatalogImage(detail.image_url) ?? null };
}

// Each lookup is its own accounting scope: its PKMNPrices reads and AI checks are recorded under a fresh
// id, and its credits are hard-capped (pricing/research-budget.ts refuses a request that could pass the cap).
// The caps are the fewest credits each lookup needs, plus a little:
//  - a value: the card record (1) and up to six pages of 20 sales, more when Check value reads further (DEEPER);
//  - a card's prices: the card record;
//  - finding a card: a few catalog searches of 8 rows and their card records;
//  - a graph series: the card record and that range's rows.
export const CREDIT_CAPS = { value: 121, prices: 2, find: 100 } as const;
/** On a busy card the newest 120 sales can be a week's, with hardly any in the chosen condition. A Check value lookup then reads
 * older ones until the condition has `enough` sales or `most` rows are held: each time as many rows as the ones in hand say it
 * takes, from `step` to `longest`, because every extra round is seconds of waiting. Each row costs a credit once, so it stops
 * while today's credits are still above `reserve`. */
export const DEEPER = { enough: 20, step: 40, longest: 200, most: 500, reserve: 5_000 } as const;
/** How many more rows to read when `used` of the newest `rows` count. With none yet, as many again. */
export function deeperStep(rows: number, used: number): number {
    const wanted = used ? (DEEPER.enough - used) * rows / used : rows;
    return Math.min(DEEPER.longest, Math.max(DEEPER.step, Math.ceil(wanted / 20) * 20));
}
/** What one press of "Load older sales" reads, and the most rows a card's list is ever read to. */
export const OLDER = { step: 100, most: 1_000 } as const;
/** Why a real sale of this very card can be out of the price and still worth listing. */
const LISTED: ReadonlySet<DropReason | null> = new Set<DropReason | null>(["other-condition", "outside-window", "foreign-seller"]);
export const seriesCap = (days: number, rowsPerDay: number) => 1 + seriesRows(days, rowsPerDay) + 10;
/** A chart's sale counts: the first read, and the longer one a quiet card may need after it. */
export const volumeCap = (period: Parameters<typeof volumeReads>[0]) => { const { first, most } = volumeReads(period), rows = volumeRowsPerDay(true); return seriesCap(first, rows) + (most > first ? seriesRows(most, rows) : 0); };
function scoped<T>(signal: AbortSignal | undefined, feature: CreditFeature, creditCap: number, work: () => Promise<T>): Promise<T> {
    // A lookup inside another (finding a card's printings) spends under the outer one's cap.
    if (getProviderContext().creditCap !== undefined) return withPriceResearchSignal(signal, work);
    const searchId = randomUUID();
    return withProviderContext({ searchId, creditCap, dailyCreditsOnly: true, feature }, () => withAiUsageContext({ searchId }, () => withPriceResearchSignal(signal, work)));
}
const cardId = (catalogId: string) => {
    const match = /^pkmnprices-(\d{1,10})$/.exec(catalogId);
    if (!match) throw new ValueInputError("Choose a card from the price catalog.");
    return Number(match[1]);
};

export interface ValueRequest { onPrimary?: (value: CardValue) => void; catalogId: string; finish?: Finish; firstEdition?: boolean; target: ValueTarget; today?: string;
    /** The API can project the final price once its response has finished. */
    onFinalQuote?: (project: QuoteProjection) => void;
    /** Reads further back when the chosen condition has few sales (DEEPER). */ deeper?: boolean;
    /** Reads the next older sales first (OLDER). */ older?: boolean;
    /** Buys no sales: the whole answer when they are saved and current, else TCGplayer's prices alone (`salesWaiting`). */ salesLater?: boolean }

export interface ValueDeps {
    get: typeof pkmnPricesGet; sales: ReturnType<typeof createSalesStore>; read: typeof readTitles; records: (saleIds: readonly number[]) => Promise<Map<number, SaleRecord>>;
    label: PhotoLabel; log: LogWrongEdition; creditsLeft: typeof pkmnPricesCreditsLeft;
    /** A supplied catalog can include a recorded second opinion for offline evaluation. */
    opinion?: ReturnType<typeof justTcgSource>;
}
const LIVE: ValueDeps = { get: pkmnPricesGet, sales: salesStore, read: readTitles, records: readRecords, label: labelCatalogPhoto, log: logWrongEdition, creditsLeft: pkmnPricesCreditsLeft };

export async function valueCard(request: ValueRequest, signal?: AbortSignal, deps: Partial<ValueDeps> = {}): Promise<CardValue> {
    const { get, sales: store, read, records: recall, label, log, creditsLeft } = { ...LIVE, ...deps };
    // A nested lookup (e.g. auctions) never reads or records the public graph.
    const standalone = getProviderContext().creditCap === undefined;
    const id = cardId(request.catalogId);
    return scoped(signal, "check-value", request.deeper ? 1 + DEEPER.most : CREDIT_CAPS.value, async () => {
        const start = performance.now();
        const detail = await get(`/cards/${id}?currency=usd`, 24);
        const detailDone = performance.now();
        const finishes = finishesOf(detail);
        const finish = request.finish ?? (finishes.length === 1 ? finishes[0] : undefined);
        if (!finish) throw new ValueInputError("Choose the card's finish: holo, reverse holo or non-holo.");
        const printing = printingFrom(detail, finish, request.firstEdition);
        // A card with a 1st Edition is read without a printing filter, so the sales PKMNPrices left unlabeled come too (printing.ts sorts them).
        const query = { cardId: id, variant: hasFirstEdition(detail, finish) ? null : printing.variant, target: request.target };
        if (request.salesLater && !await store.current(query)) {
            printing.image = await photoForPrinting(printing, printing.edition, { signal, label, log, backup: backupFor(get) });
            return { printing, target: request.target, estimate: { price: null, estimated: false, basis: "", salesUsed: 0, inCondition: 0, windowDays: null, scale: null }, sales: [],
                tcgplayer: parseConditionPrices(detail, printing.variant), conditions: [], mix: {}, checkedAt: new Date().toISOString(), notes: [], salesWaiting: true };
        }
        const band = standalone && request.target.kind === "raw" && request.target.condition !== "any"
            ? request.target.condition : undefined;
        const graphDay = request.today ?? new Date().toISOString().slice(0, 10);
        // Overlap a single optional history read with the existing lookup.
        const history = band && !request.today && !Object.keys(deps).length && replayMode() === "off"
            ? daySeries(printing, band, graphDay, null, readDays) : undefined;
        // A first look at the catalog photo takes seconds; the sales don't wait for it.
        const photo = photoForPrinting(printing, printing.edition, { signal, label, log, backup: backupFor(get) });
        photo.catch(() => {});
        const tcgplayer = parseConditionPrices(detail, printing.variant);
        let opinion = deps.get ? deps.opinion ?? null : null;
        if (!deps.get && object(detail) && replayMode() === "off") {
            try {
                requireSpendingLease();
                opinion = justTcgSource(detail.tcg_player_id, signal);
            } catch { /* An unavailable spending lease disables the optional quote. */ }
        }
        // A new card's sales arrive a page at a time: each full batch of titles is read while the next pages load.
        // The batches stay the size they'd be with every sale in hand, so there are no extra calls.
        const pages = () => {
            const waiting: SoldSale[] = [], early = new Set<number>(), started: ReturnType<typeof read>[] = [];
            return {
                onSales(page: SoldSale[]) {
                    for (const sale of needsRead(page, printing, request.target)) if (!early.has(sale.id)) { early.add(sale.id); waiting.push(sale); }
                    while (waiting.length >= READ_BATCH) {
                        const batch = read(waiting.splice(0, READ_BATCH), signal, { cardId: id, fresh: true });
                        batch.catch(() => {});
                        started.push(batch);
                    }
                },
                /** The reads begun so far and one of the sales they leave out. */
                finish(asked: readonly SoldSale[], fresh: boolean) {
                    const begun = new Set([...early].filter(saleId => !waiting.some(sale => sale.id === saleId)));
                    return Promise.all([...started, read(asked.filter(sale => !begun.has(sale.id)), signal, { cardId: id, fresh })]);
                },
            };
        };
        const newest = pages();
        let { sales, complete, first, rows } = await store.load(query, newest.onSales);
        signal?.throwIfAborted();
        const salesDone = performance.now();
        let asked = needsRead(sales, printing, request.target);
        const records = new Map<number, SaleRecord>(), recalled = new Set<number>();
        const recallRecords = async () => {
            const fresh = sales.filter(sale => !recalled.has(sale.id)).map(sale => sale.id);
            for (const saleId of fresh) recalled.add(saleId);
            for (const [saleId, record] of await recall(fresh)) records.set(saleId, record);
        };
        const [answers] = await Promise.all([newest.finish(asked, first === true), recallRecords()]);
        const reads = new Map(answers.flatMap(answer => [...answer.reads]));
        signal?.throwIfAborted();
        const today = request.today ?? new Date().toISOString().slice(0, 10);
        const judged = () => {
            const unread = new Set(asked.filter(sale => !reads.has(sale.id)).map(sale => sale.id));
            const usable = sales.filter(sale => !unread.has(sale.id));
            return { unread, usable, checked: checkSales(usable, printing, request.target, reads, records) };
        };
        const raw = request.target.kind === "raw";
        /** The whole answer from the sales in hand. TCGplayer's current prices join later. */
        const answer = () => {
            const { unread, usable, checked } = judged();
            // Every condition from the same sales, each worked out on its own copy (an estimate marks the sales it used).
            let anySales: CheckedSale[] = [];
            const salesIn = new Map<ConditionCode, CheckedSale[]>();
            const conditions: ConditionEstimate[] = raw ? (["any", ...CONDITION_CODES] as const).map(condition => {
                const copy = checked.map(sale => ({ ...sale }));
                const each = estimateValue(copy, { kind: "raw", condition }, today, reads);
                if (condition === "any") anySales = copy;
                else salesIn.set(condition, salesToPrice(copy));
                return { condition, price: each.price, estimated: each.estimated, salesUsed: each.salesUsed, windowDays: each.windowDays };
            }) : [];
            const estimate = estimateValue(checked, request.target, today, reads);
            if (!complete && estimate.price !== null) estimate.basis += "; based on a limited saved sample, so older sales may be missing";
            const result: CardValue = { printing, target: request.target, estimate, sales: checked,
                // The mixed estimate judges the sales of every condition, so its copy knows which prices are far from the rest.
                otherSaleIds: (raw ? anySales : checked).filter((sale, index) => !checked[index]!.counted && (sale.counted || LISTED.has(sale.reason))).map(sale => sale.id),
                salesCoverage: { sampled: sales.length, complete, ...(rows !== undefined && rows < OLDER.most && { older: true }) }, tcgplayer, conditions, mix: raw ? conditionMix(anySales) : {}, checkedAt: new Date().toISOString(), notes: [] };
            // Our own price: from the sales now, then with the market price of each condition JustTCG has one for, once it answers.
            // Mixed with a reprint, a condition none of whose sales is known to be this card has no price: TCGplayer's number alone is too little there.
            // Where most checked sales are the reprint, TCGplayer's number stands alone only with enough confirmed originals behind the printing.
            const originals = new Set([...salesIn.values()].flat().filter(sale => sale.counted && records.get(sale.id)?.shows === "this card").map(sale => sale.id));
            const mixed = needsOriginalPhoto(printing, request.target) || originals.size < ORIGINALS_FOR_MARKET && mostlyReprints(usable, printing, request.target, reads, records);
            const priced = (market: readonly ConditionPrice[]) => {
                if (request.target.kind === "graded") result.pokescout = pokescoutPrice(request.target, salesToPrice(checked), today, null);
                else if (request.target.condition !== "any") {
                    const condition = request.target.condition, salesOf = (code: ConditionCode) => salesIn.get(code) ?? [], modern = isModernSet(printing.set);
                    const price = mixed && !salesOf(condition).length ? null : pokescoutPriceInOrder(condition, salesOf, today, code => mixed && !salesOf(code).length ? null : market.find(row => row.condition === code)?.price ?? null, modern);
                    result.pokescout = price?.nearby ? { ...price, nearby: { ...price.nearby, days: nearbyDays(condition, salesOf, price.nearby, today, modern) } } : price;
                }
            };
            priced([]);
            return { result, unread, usable, conditions, estimate, priced, salesIn };
        };
        let shown = false, preliminary: number | null | undefined;
        const showFirst = (value: CardValue) => { if (preliminary === undefined) preliminary = value.pokescout?.price ?? null; request.onPrimary?.(value); };
        // A saved list can hold sales from before its cursor, so what is held counts too, and a step that brings nothing new is the last.
        let failed = answers.some(answer => answer.failed);
        const readOlder = async (most: number): Promise<boolean> => {
            const left = await creditsLeft().catch(() => null);
            if (left === null || left < DEEPER.reserve) return false;
            const held = sales.length, next = pages();
            // The sales in hand still price the card when older ones can't be read.
            const older = await store.load(query, next.onSales, most).catch(error => {
                signal?.throwIfAborted();
                console.error("Older sales could not be read:", error instanceof Error ? error.message : error);
                return null;
            });
            if (!older) return false;
            ({ sales, complete, rows } = older);
            asked = needsRead(sales, printing, request.target);
            const [answers] = await Promise.all([next.finish(asked.filter(sale => !reads.has(sale.id)), true), recallRecords()]);
            for (const answer of answers) for (const [saleId, value] of answer.reads) reads.set(saleId, value);
            signal?.throwIfAborted();
            failed = answers.some(answer => answer.failed);
            return sales.length > held;
        };
        if (request.older && rows !== undefined && rows < OLDER.most) await readOlder(Math.min(rows + OLDER.step, OLDER.most));
        else if (request.deeper && !request.salesLater && band) while (!failed && rows !== undefined && Math.max(rows, sales.length) < DEEPER.most) {
            const used = estimateValue(judged().checked, request.target, today, reads).salesUsed;
            if (used >= DEEPER.enough) break;
            // Twenty more pages take several seconds: the page gets what is in hand first, and our own price once they are read.
            if (!shown && request.onPrimary) {
                const { result } = answer();
                result.sold = await soldSummaries(result, null);
                showFirst(result);
                shown = true;
            }
            // A saved list ahead of its cursor is catching up on sales it holds, so it goes a short step at a time.
            if (!await readOlder(Math.min(rows + (sales.length > rows ? DEEPER.step : deeperStep(rows, used)), DEEPER.most))) break;
        }
        const titlesDone = performance.now();
        printing.image = await photo;
        const { result, unread, usable, conditions, estimate, priced, salesIn } = answer();
        if (!standalone) rememberEstimateSales(result, today, salesIn);
        if (band) {
            const liveDay = result.checkedAt.slice(0, 10);
            const prior = await history ?? [];
            const observation = closedDayEstimate(usable, printing, band, today, reads, records);
            const limited = !complete || unread.size > 0;
            // A shorter sample cannot overwrite a complete same-day observation.
            if (observation && (!limited || prior.at(-1)?.date !== today)) {
                if (prior.at(-1)?.date === today) prior.pop();
                prior.push({ date: today, evidence: "sales", ...observation, ...(limited && { limited: true }) });
                if (history && !limited && liveDay === today && today === graphDay)
                    observe(() => dayObservation(printing, band, today, observation.price, observation));
            }
            result.pokescoutDays = prior;
        }
        result.sold = await soldSummaries(result, null);
        observe(() => ({ table: "value_snapshots", key: digest(JSON.stringify([id, printing.variant, request.target, result.checkedAt])),
            data: { printing: projectPrinting(printing), variant: printing.variant, target: request.target, checkedAt: result.checkedAt,
                price: estimate.price, salesUsed: estimate.salesUsed, conditions, tcgplayer } }));
        const primaryDone = performance.now();
        if (request.onPrimary && (opinion || shown)) showFirst(result);
        let market: ConditionPrice[] = [];
        if (opinion) {
            result.sold = await soldSummaries(result, opinion);
            // The same reply prices every condition and grade of this printing, more than the page shows. Already in hand: no wait, no call.
            const quotes = await opinion.quotes(printing).catch(() => []);
            if (quotes.length) {
                if (raw) {
                    const current = currentPrices(quotes, result.checkedAt);
                    result.tcgplayer = onePrice(tcgplayer, current, conditions);
                    market = result.tcgplayer.filter(row => current.some(({ condition }) => condition === row.condition));
                    priced(market);
                }
                observe(() => quoteDayObservation(printing, result.checkedAt, quotes));
            }
        }
        // A raw "any" lookup has no headline. A null price for a specific target
        // is an abstention and must still count towards coverage.
        if (request.onFinalQuote && standalone && !request.today && result.pokescout !== undefined && replayMode() === "off") {
            const lookup = getProviderContext().searchId ?? randomUUID();
            request.onFinalQuote(() => finalQuote(result, { lookup, pricingDay: today, unread, market, salesIn, preliminary, twoEditions: query.variant === null,
                tcgplayerId: object(detail) ? Number(detail.tcg_player_id) || null : null }, new Date().toISOString()));
        }
        console.info("value-timing-ms", JSON.stringify({ detail: Math.round(detailDone - start),
            sales: Math.round(salesDone - detailDone), titles: Math.round(titlesDone - salesDone),
            primary: Math.round(primaryDone - start), total: Math.round(performance.now() - start), justTcgIncluded: result.sold.some(row => row.source === "justtcg") }));
        return result;
    });
}

/** Each stated condition's share of the "any condition" estimate's sales, by each sale's weight in it (unknown left out). */
export function conditionMix(sales: readonly CheckedSale[]): Partial<Record<(typeof CONDITION_CODES)[number], number>> {
    const used = sales.filter(sale => sale.counted && sale.weight > 0 && sale.condition && sale.condition !== "unknown");
    const total = used.reduce((sum, sale) => sum + sale.weight, 0);
    const mix: Partial<Record<(typeof CONDITION_CODES)[number], number>> = {};
    for (const sale of used) { const code = sale.condition as (typeof CONDITION_CODES)[number]; mix[code] = (mix[code] ?? 0) + sale.weight / total; }
    return mix;
}

/** TCGplayer's prices and the printing, without the eBay sales: one cached catalog read, so the page shows them at once.
 * `photo: false` when the page already has the card's picture, or is waiting for it elsewhere. */
export async function cardPrices(request: Omit<ValueRequest, "target"> & { photo?: boolean }, signal?: AbortSignal, get = pkmnPricesGet, label = labelCatalogPhoto, log = logWrongEdition): Promise<CardPrices> {
    const id = cardId(request.catalogId);
    return scoped(signal, "check-value", CREDIT_CAPS.prices, async () => {
        const detail = await get(`/cards/${id}?currency=usd`, 24);
        const finishes = finishesOf(detail);
        const finish = request.finish ?? (finishes.length === 1 ? finishes[0] : undefined);
        if (!finish) throw new ValueInputError("Choose the card's finish: holo, reverse holo or non-holo.");
        const printing = printingFrom(detail, finish, request.firstEdition);
        printing.image = request.photo === false ? null : await photoForPrinting(printing, printing.edition, { signal, label, log, backup: backupFor(get) });
        return { printing, tcgplayer: parseConditionPrices(detail, printing.variant) };
    });
}

/** Daily eBay sale counts for the trend graph, from PKMNPrices (kept per card in series-store.ts). Independent of the value. */
export async function cardVolume(catalogId: string, finish: Finish, graded: boolean, periodDays: number, signal?: AbortSignal, get = pkmnPricesGet, firstEdition = false): Promise<DailyVolume[]> {
    const id = cardId(catalogId), period = seriesPeriod(periodDays);
    return scoped(signal, "check-value-chart", volumeCap(period), async () => {
        const detail = await get(`/cards/${id}?currency=usd`, 24);
        const printing = printingFrom(detail, finish, firstEdition);
        return loadVolume(id, printing.variant, graded, period, seriesFor(get), !firstEdition && hasFirstEdition(detail, finish));
    });
}

/** TCGplayer's daily price for one condition, for the trend graph: PKMNPrices doesn't split eBay sales by condition. */
export async function conditionHistory(catalogId: string, finish: Finish, condition: ConditionCode, periodDays: number, signal?: AbortSignal, get = pkmnPricesGet, firstEdition = false): Promise<DailyPrice[]> {
    const id = cardId(catalogId), period = seriesPeriod(periodDays);
    return scoped(signal, "check-value-chart", seriesCap(period, 1), async () => {
        const printing = printingFrom(await get(`/cards/${id}?currency=usd`, 24), finish, firstEdition);
        return loadConditionHistory(id, printing.variant, condition, period, seriesFor(get));
    });
}
function seriesPeriod(days: number) {
    const period = VOLUME_PERIODS.find(item => item === days);
    if (!period) throw new ValueInputError("Choose 30, 90, 180 or 365 days.");
    return period;
}
const seriesFor = (get: typeof pkmnPricesGet) => get === pkmnPricesGet ? seriesStore : createSeriesStore({ get, store: memoryStore() });
function memoryStore() {
    const saved = new Map<string, any>();
    return { read: async (key: string) => saved.get(key) ?? null, write: async (key: string, value: unknown) => { saved.set(key, value); } };
}

export interface PrintingOption { catalogId: string; name: string; number: string; set: string; finish: Finish; firstEdition: boolean; edition: CardPrinting["edition"]; image: string | null }

type CardQuery = { name: string; number?: string | null; set?: string | null; datedChoice?: CatalogChoice; totalMissing?: boolean };
/** Classic Collection reprints keep the original's name and number, so a list of only those may be missing the original.
 * It's looked for when a full number was typed and the reprint wasn't asked for by name. */
const onlyReprints = (cards: readonly { set: string }[], number: string | null | undefined, words: string) =>
    cards.length > 0 && Boolean(number?.includes("/")) && !/\b(?:celebrations?|classic)\b/i.test(words) && cards.every(card => /\bclassic collection\b/i.test(card.set));
/** "004/102" and "4" are the same card; "TG13/TG30" is "tg13". */
const localNumber = (number: string) => number.split("/")[0]!.trim().toLowerCase().replace(/^0+(?=\w)/, "");
const BASE_SET = /^base set(?: \(shadowless\))?$/i;
/** Base Set's Unlimited copies are on one catalog record and its Shadowless and 1st Edition copies on another, and a
 * name-and-number search finds only one of them. Bring in the other so every edition is a choice. */
export async function withBaseSetEditions(options: PrintingOption[], printings: typeof printingOptions, signal?: AbortSignal): Promise<PrintingOption[]> {
    const known = options.find(option => BASE_SET.test(option.set));
    if (!known) return options;
    const sets = ["Base Set", "Base Set (Shadowless)"].filter(set => !options.some(option => option.set.toLowerCase() === set.toLowerCase()));
    const found = (await Promise.all(sets.map(set => printings({ name: known.name, number: known.number, set }, signal).catch(error => {
        signal?.throwIfAborted();
        console.warn("Other editions not found:", error instanceof Error ? error.message : error);
        return [];
    }))))
        .flat().filter(option => BASE_SET.test(option.set) && localNumber(option.number) === localNumber(known.number));
    const all = [...options, ...found];
    return all.filter((option, index) => all.findIndex(other => other.catalogId === option.catalogId && other.finish === option.finish && other.firstEdition === option.firstEdition) === index);
}

// Words people type that aren't part of a card's name or set: years, finishes, editions, filler.
const NOISE = /\b(?:(?:19|20)\d{2}|pok[eé]mon|tcg|cards?|holo(?:foil|graphic)?|non[\s-]?holo|reverse(?:[\s-]holo)?|foil|1st(?:\s+ed(?:ition)?)?|first\s+edition|unlimited|shadowless|english|eng)\b/gi;

/** The catalog lookups to try, best first: as given, then typed text read as name plus set
 * ("blastoise base set" → Blastoise in Base Set), then the name alone. At most 4 lookups. */
export function catalogQueries(card: CardQuery): CardQuery[] {
    const name = card.name.trim(), number = card.number?.trim() || null, set = card.set?.trim() || null;
    const tries: CardQuery[] = [{ name, number, set }];
    if (set && number) tries.push({ name, number, set: null });
    const words = name.replace(NOISE, " ").replace(/[^\p{L}\p{N}'&.\- ]+/gu, " ").split(/\s+/).filter(Boolean);
    if (!set && words.length) {
        const cleaned = words.join(" ");
        if (cleaned.toLowerCase() !== name.toLowerCase()) tries.push({ name: cleaned, number, set: null });
        // Its form stays with the name: a "Charizard VMAX" is never an ordinary Charizard. An "EX" may be the set's ("Rayquaza EX Dragon").
        const shortest = Math.max(1, words.findIndex(word => /^(?:gx|v|vmax|vstar)$/i.test(word)) + 1);
        // Short names first: most card names are one or two words, and the rest is the set.
        for (let split = shortest; split < words.length && tries.length < 4; split++)
            tries.push({ name: words.slice(0, split).join(" "), number, set: words.slice(split).join(" ") });
        if (words.length > shortest && tries.length < 4) tries.push({ name: words.slice(0, shortest).join(" "), number, set: null });
    }
    const seen = new Set<string>();
    return tries.filter(query => { const key = JSON.stringify([query.name.toLowerCase(), query.number, query.set?.toLowerCase() ?? null]); if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, 4);
}

const tcgdexPhoto = tcgdexImageLookup(), foundPhotos = new Map<string, string>();
/** TCGdex's free photo of a card the price catalog has none of. The value never waits long for it, and stubbed lookups never ask. */
const backupFor = (get: typeof pkmnPricesGet): BackupLookup | undefined => get !== pkmnPricesGet || replayMode() !== "off" ? undefined : async card => {
    const key = JSON.stringify([card.name, card.set, card.number]), found = foundPhotos.get(key);
    if (found) return found;
    const asked = tcgdexPhoto(card).then(url => { if (url) foundPhotos.set(key, url); return url; }).catch(() => null);
    let timer: ReturnType<typeof setTimeout> | undefined;
    return Promise.race([asked, new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 2_000); })]).finally(() => clearTimeout(timer));
};

// A first look at a stock photo takes seconds, so choices are found without waiting for it: they carry no picture until withPhotos.
const photos = new WeakMap<PrintingOption, Promise<string | null>>();
/** The picture each choice is still waiting for, by its place in the list. */
export const waitingPhotos = (options: readonly PrintingOption[]) => options.flatMap((option, index) => {
    const photo = photos.get(option);
    return photo ? [{ index, photo }] : [];
});
/** The same choices once every picture is in. */
export const withPhotos = (options: readonly PrintingOption[]): Promise<PrintingOption[]> =>
    Promise.all(options.map(async option => ({ ...option, image: await photos.get(option) ?? option.image })));

/** One choice per catalog record and finish, and a 1st Edition one where the record prices it separately.
 * Each choice shows the record's stock photo only when the photo shows that choice's edition. */
export const printingsFromChoices = async (...args: Parameters<typeof startPrintings>): Promise<PrintingOption[]> => withPhotos(await startPrintings(...args));
export async function startPrintings(choices: readonly CatalogChoice[], get = pkmnPricesGet, label: PhotoLabel = labelCatalogPhoto, logWrong: LogWrongEdition = logWrongEdition): Promise<PrintingOption[]> {
    // A record's printings share one photo and one check: log a wrong edition once per photo and edition.
    const logged = new Set<string>();
    const log: LogWrongEdition = async entry => { if (logged.has(entry.url + entry.wanted)) return; logged.add(entry.url + entry.wanted); await logWrong(entry); };
    const records = choices.filter(choice => choice.catalogId.startsWith("pkmnprices-")).slice(0, 8);
    // Every printing of a record shares its photo: check each photo once.
    const checks = new Map<string, ReturnType<PhotoLabel>>();
    const once: PhotoLabel = (url, set, signal) => checks.get(url) ?? checks.set(url, label(url, set, signal)).get(url)!;
    const lists = await Promise.all(records.map(async choice => {
        const detail = await get(`/cards/${cardId(choice.catalogId)}?currency=usd`, 24).catch(() => null);
        const finishes = detail ? finishesOf(detail) : choice.finishes;
        const base = { catalogId: choice.catalogId, name: choice.name, number: choice.number, set: choice.set };
        const printings = finishes.flatMap(finish => {
            const firstOnly = titleEdition(variantFor(detail, finish) ?? "") === "first-edition";
            const standard = { ...base, finish, firstEdition: firstOnly,
                edition: firstOnly ? "first-edition" as const : choice.edition ?? null };
            return detail && hasFirstEdition(detail, finish)
                ? [standard, { ...base, finish, firstEdition: true, edition: "first-edition" as const }] : [standard];
        });
        return printings.map(printing => {
            const option: PrintingOption = { ...printing, image: null };
            photos.set(option, photoForPrinting({ ...base, finish: option.finish, image: choice.image ?? null }, option.edition, { label: once, log, backup: backupFor(get) })
                .catch(error => { console.warn("Printing photo failed:", error instanceof Error ? error.message : error); return null; }));
            return option;
        });
    }));
    return lists.flat();
}

// Find a card's own reading of free text (nicknames, misspellings, then one checked AI read of the
// wording) and its catalog match. Check value skips only the catalog photo check, which it doesn't show.
const optionEdition = (option: PrintingOption) => option.firstEdition ? "first-edition" : option.edition ?? catalogEdition(option.set) ?? "unlimited";

function checkDatedCatalog(status?: CatalogResolution["status"]) {
    if (status === "unavailable")
        throw new SearchInterpretationError("The card catalog is temporarily unavailable. Try again shortly.", "CATALOG_UNAVAILABLE", 503);
}

const planValueSearch = createSearchPlanner({
    photoEditions: async choices => choices,
    interpret: async (...args) => {
        const start = performance.now();
        try { return await planSearch(...args); }
        finally { console.info("value-timing-ms", JSON.stringify({ interpretation: Math.round(performance.now() - start) })); }
    },
    catalog: async (...args) => {
        const start = performance.now();
        try { return await valueCatalog(...args); }
        finally { console.info("value-timing-ms", JSON.stringify({ catalog: Math.round(performance.now() - start) })); }
    },
});

export interface CardFind { input: string; options: PrintingOption[]; target: ValueTarget | null; notes: string[]; truncated: boolean }
/** "charizard base set holo", "moonbreon psa 10", "1st edition blastoise": the printings it could be, and a grade or condition when one was typed. */
export async function findCardForValue(input: string, signal?: AbortSignal, deps = { plan: planValueSearch, printings: printingOptions, get: pkmnPricesGet }): Promise<CardFind> {
    const found = await findTypedCard(input, signal, deps);
    // "Jirachi EX Hidden Legends": the EX is the set's, though it reads as Jirachi ex. A real ex is found the first time.
    const plain = found.options.length ? input : input.replace(EX_ERA_SET, "");
    const answer = plain === input ? found : { ...await findTypedCard(plain, signal, deps), input: found.input };
    return answer.options.length ? answer : { ...answer, options: await undatedCard(input, signal, deps.printings) };
}
// Ancient Mew was given away with the 2000 movie. The price catalog keeps it in a group with no release date and no promo
// set name, so a typed year or "promo" matches nothing there. Its full name is on no other card, so the name alone finds it.
const UNDATED_CARDS = ["Ancient Mew"], UNDATED_GROUP = /^miscellaneous cards (?:&|and) products$/i, PROMO_WORDS = /\b(?:movie\s+)?promos?\b/gi;
async function undatedCard(input: string, signal: AbortSignal | undefined, printings: typeof printingOptions): Promise<PrintingOption[]> {
    const typed = tidyCardText(input).text.replace(SLAB, " ").replace(NOISE, " ").replace(PROMO_WORDS, " ").replace(/\s+/g, " ").trim();
    const name = UNDATED_CARDS.find(card => sameCatalogName(card, typed));
    if (!name || titleEdition(input) === "first-edition") return [];
    return (await printings({ name, number: null, set: null }, signal)).filter(option => UNDATED_GROUP.test(option.set) && sameCatalogName(option.name, name));
}
const EX_ERA_SET = /\bEX\s+(?=(?:Ruby (?:&|and) Sapphire|Sandstorm|Dragon|Team Magma vs\.? Team Aqua|Hidden Legends|Fire ?Red (?:&|and) Leaf ?Green|Team Rocket Returns|Deoxys|Emerald|Unseen Forces|Delta Species|Legend Maker|Holon Phantoms|Crystal Guardians|Power Keepers)\b)/i;
async function findTypedCard(input: string, signal: AbortSignal | undefined, deps: { plan: typeof planValueSearch; printings: typeof printingOptions; get: typeof pkmnPricesGet }): Promise<CardFind> {
    return scoped(signal, "check-value", CREDIT_CAPS.find, async () => {
        const explicit = titleEdition(input);
        let plan: Awaited<ReturnType<typeof planValueSearch>>;
        try { plan = await deps.plan({ input }, signal); }
        catch (error) {
            // Find a card turns away what its deal search can't compare (an SGC slab, a rarity it has no field for).
            // A value lookup can still find the card from the words alone; another language it can't.
            if (!(error instanceof SearchInterpretationError) || error.status >= 500) throw error;
            if (FOREIGN.test(input)) throw new ValueInputError("Values here are for English cards only.");
            const fallback = await findByWords(input, signal, deps.printings);
            if (explicit) fallback.options = fallback.options.filter(option => optionEdition(option) === explicit);
            return fallback;
        }
        signal?.throwIfAborted();
        const catalogDone = performance.now();
        const criteria = { ...plan.criteria, edition: explicit ?? plan.criteria.edition };
        const year = numberedPromo(criteria) ? null : plan.year;
        const dated = year != null;
        if (dated) checkDatedCatalog(plan.catalogStatus);
        const choices = dated ? plan.choices.filter(choice => matchesRequest(criteria, choice, year)) : plan.choices;
        let options = await startPrintings(choices, deps.get);
        // A match only TCGdex knew (no price record yet in hand) is looked up in the price catalog by name and number.
        if (!options.length) for (const choice of choices.slice(0, 4)) {
            const found = await deps.printings({ name: choice.name, number: dated ? criteria.number || choice.number : choice.number,
                ...(dated ? { set: choice.set, datedChoice: choice } : { set: null }) }, signal);
            options.push(...found.filter(item => !options.some(other => other.catalogId === item.catalogId && other.finish === item.finish && other.firstEdition === item.firstEdition)));
        }
        if (!dated && !options.length) options = await deps.printings({ name: criteria.name, number: criteria.number || null, set: criteria.set || null }, signal);
        // The starter deck's Machamp is a Base Set card that the catalog files elsewhere.
        const starter = /^machamp$/i.test(criteria.name) && /^base set$/i.test(criteria.set ?? "");
        if (!dated && !options.length && starter && (!criteria.number || /^0*8(?:\/102)?$/.test(criteria.number)))
            options = await deps.printings({ name: "Machamp", number: "8/102", set: null }, signal);
        // "Charizard 151": the set printed only a Charizard ex. The catalog wants the full printed name, so try the usual endings.
        if (!dated && !options.length && criteria.set && !/\b(?:ex|v|vmax|vstar|gx)\b/i.test(criteria.name))
            for (const ending of ["ex", "V", "VMAX", "VSTAR", "GX"]) {
                options = await deps.printings({ name: `${criteria.name} ${ending}`, number: criteria.number || null, set: criteria.set }, signal);
                if (options.length) break;
            }
        // PKMNPrices files Base Set 1st Edition under its Shadowless record, so an edition the catalog match
        // missed by a number-only match needs a set lookup. Never substitute another edition.
        const edition = criteria.edition;
        if (edition && edition !== "any") {
            const wanted = (option: PrintingOption) => optionEdition(option) === edition;
            if ((!dated || choices.length) && !options.some(wanted)) {
                const known = options[0];
                const base = /^base(?: set)?(?: \(shadowless\))?$/i.test(known?.set || criteria.set || "");
                const shadow = base && edition !== "unlimited";
                const reference = dated && (known ? choices.find(item => matchesDatedCard(item, known))
                    : choices.length === 1 ? choices[0] : undefined);
                let more: PrintingOption[] = [];
                if (reference && (shadow || known)) {
                    more = await deps.printings({ name: reference.name, number: reference.number,
                        set: shadow ? "Base Set (Shadowless)" : reference.set, datedChoice: reference }, signal);
                } else if (!dated && shadow) {
                    more = await deps.printings({ name: known?.name ?? criteria.name, number: null, set: "Base Set (Shadowless)" }, signal);
                } else if (!dated && known) {
                    more = await deps.printings({ name: known.name, number: known.number, set: null }, signal);
                }
                const number = known?.number || criteria.number;
                options = more.filter(option => (!number || localNumber(option.number) === localNumber(number))
                    && (base ? /^base set(?: \(shadowless\))?$/i.test(option.set) : !known || option.set === known.set));
            }
            options = options.filter(wanted);
        }
        // Base Set's Shadowless and 1st Edition copies are a record of their own, so with no edition typed they're offered beside Unlimited.
        else if (!dated && options.length && options.every(option => /^base set$/i.test(option.set)) && new Set(options.map(option => option.catalogId)).size === 1) {
            options = await withBaseSetEditions(options, deps.printings, signal);
        }
        if (dated) options = options.filter(option => choices.some(reference => matchesDatedOption(reference, option, criteria.number)));
        // A finish the collector typed must match. One filled in from the catalog is only a preference.
        const typedFinish = dated && /\b(?:holo|reverse|foil)/i.test(input);
        if (criteria.finish && criteria.finish !== "any" && (typedFinish || options.some(o => o.finish === criteria.finish)))
            options = options.filter(o => o.finish === criteria.finish);
        if (!dated && onlyReprints(options, criteria.number, input)) {
            const originals = await deps.printings({ name: criteria.name, number: criteria.number, totalMissing: true }, signal);
            options = [...originals.filter(option => !explicit || optionEdition(option) === explicit), ...options];
        }
        const notes: string[] = [];
        // A set that was named counts: the same name and number in another set is another card, often at another price.
        const named = plan.setFilled || starter ? "" : criteria.set;
        if (named && !dated && options.length) {
            const elsewhere = options[0]!;
            options = options.filter(option => setsAgree(option.set, named) || sameSet(option.set, named) || setNames(option.set, named));
            if (!options.length) notes.push(`We couldn’t find it in ${named}. ${elsewhere.name} ${elsewhere.number} is also in ${elsewhere.set}: name that set to see its price.`);
        }
        if (plan.year == null && !options.length && !/\bpromos?\b/i.test(input)) {
            const near = await nearbyCards(criteria, input, signal, deps.printings);
            options = near.options.filter(option => (!explicit || optionEdition(option) === explicit)
                && (!criteria.finish || criteria.finish === "any" || option.finish === criteria.finish));
            if (options.length) notes.splice(0, notes.length, ...near.note ? [near.note] : []);
        }
        const band = valueConditionForFilter(criteria.condition);
        const target: ValueTarget | null = criteria.grader && criteria.grader !== "raw" && criteria.grade ? { kind: "graded", grader: criteria.grader, grade: criteria.grade, qualifier: null }
            : band ? { kind: "raw", condition: band } : null;
        console.info("value-timing-ms", JSON.stringify({ printings: Math.round(performance.now() - catalogDone) }));
        return { input: plan.input, options, target, notes: [...plan.notes.filter(note => note.startsWith("Read “")), ...notes], truncated: Boolean(plan.truncated) };
    });
}

/** "Neo" and "Gym" name a series, not a set: "umbreon neo" is in Neo Discovery. */
const SERIES: [RegExp, string[]][] = [[/\bneo\b(?!\s+(?:genesis|discovery|revelation|destiny)\b)/i, ["Neo Genesis", "Neo Discovery", "Neo Revelation", "Neo Destiny"]],
    [/\bgym\b(?!\s+(?:heroes|challenge)\b)/i, ["Gym Heroes", "Gym Challenge"]]];
const SHORT_SETS: [RegExp, string][] = [[/\bbase\b(?!\s+(?:set\s+)?2\b)(?:\s+set\b)?/i, "Base Set"], [/\b(?:team\s+)?rocket\b(?!['’]?s\b|\s+returns\b)/i, "Team Rocket"]];
/** When nothing matches: the card in every set of a typed series, then, for a number the set doesn't have on that card, the
 * card's real ones there ("charizard 5/102 base" is 4/102). The note says which number was wrong. */
async function nearbyCards({ name, number, set }: { name: string; number?: string; set?: string }, input: string, signal: AbortSignal | undefined, printings: typeof printingOptions): Promise<{ options: PrintingOption[]; note?: string }> {
    const series = SERIES.find(([typed]) => typed.test(input))?.[1];
    if (series) {
        const options = (await Promise.all(series.map(each => printings({ name, number: number || null, set: each }, signal)))).flat();
        const found = options.filter((option, index) => series.includes(option.set) && options.findIndex(other => other.catalogId === option.catalogId && other.finish === option.finish && other.firstEdition === option.firstEdition) === index);
        if (found.length) return { options: found };
    }
    // "base" and "rocket" are how people say Base Set and Team Rocket; the word can also be left in the name, or nowhere.
    const short = SHORT_SETS.find(([typed]) => typed.test(set || input)), where = short?.[1] ?? set;
    if (!number?.includes("/") || !where) return { options: [] };
    const options = await printings({ name: short && !set ? name.replace(short[0], " ").replace(/\s+/g, " ").trim() || name : name, number: null, set: where }, signal);
    const plain = (printed: string) => printed.replace(/^0+(?=\d)/, ""), numbers = [...new Set(options.map(option => plain(option.number)))];
    return { options, note: `${where} has no ${options[0]?.name ?? name} ${number}. ${numbers.length === 1 ? `It’s ${numbers[0]}.` : "These are the ones it has."}` };
}

/** The exact card a price list named, by TCGplayer id, so nothing is read from text and no AI is used. Its printing comes
 * first, with that finish's other editions behind it; a printing the record doesn't name leaves its finishes to choose from.
 * It opens on Near Mint, the price those lists show. Null when the catalog has no record under that id. */
export async function findListedCard({ tcgplayerId, printing }: ListedCard, input: string, signal?: AbortSignal, get = pkmnPricesGet): Promise<CardFind | null> {
    return scoped(signal, "check-value", CREDIT_CAPS.find, async () => {
        // The same request the Movers pictures make, so its week-long cache usually answers.
        const listed = await get("/cards?" + new URLSearchParams({ tcg_player_id: tcgplayerId, per_page: "1", page: "1" }), 24 * 7);
        const row = object(listed) && Array.isArray(listed.data) ? listed.data[0] : null;
        if (!object(row) || String(row.tcg_player_id) !== tcgplayerId || !Number.isSafeInteger(row.id)) return null;
        const detail = await get(`/cards/${row.id}?currency=usd`, 24), finishes = finishesOf(detail);
        if (!finishes.length) return null;
        const { catalogId, number, set, image } = printingFrom(detail, finishes[0]!);
        const options = await startPrintings([{ catalogId, name: printedCatalogName(detail as Json), number, set, edition: catalogEdition(set), year: null, finishes,
            ...(image && { image }), sourceUrl: `https://api.pkmnprices.com/v1/cards/${row.id}` }], get);
        const plain = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
        const variants = priceVariants(detail), named = variants.find(variant => plain(variant.label) === plain(printing)) ?? (variants.length === 1 ? variants[0] : undefined);
        const asked = named && options.find(option => option.finish === named.finish && option.firstEdition === named.first);
        return { input, options: asked ? [asked, ...options.filter(option => option !== asked && option.finish === asked.finish)] : options,
            target: { kind: "raw", condition: "NM" }, notes: [], truncated: false };
    });
}

const FOREIGN = /\b(?:japanese|japan|jpn|korean|chinese|german|french|italian|spanish|portuguese)\b/i;
const SLAB = /\b(PSA|CGC|BGS|SGC)\s*(?:grade\s*)?(10|[1-9](?:\.5)?)\b/i;
const RARITY = /\b(?:special illustration(?: rare)?|illustration rare|secret rare|ultra rare|hyper rare|full art|alt(?:ernate)? art|sir|ir|rare holo|rare)\b/gi;
/** The words alone, read in code: the catalog's name, number and set search, with a slab grade pulled out first. */
async function findByWords(input: string, signal: AbortSignal | undefined, printings: typeof printingOptions): Promise<CardFind> {
    const tidied = tidyCardText(input.replace(/[０-９＃／]/g, character => character.normalize("NFKC")));
    const slab = SLAB.exec(tidied.text);
    const plain = tidied.text.replace(SLAB, " ").replace(RARITY, " ").replace(/\s+/g, " ").trim();
    // "SWSH260" is a card's own number only beside "Promo". Elsewhere such a code can name a set.
    const words = /\bpromos?\b/i.test(plain) ? plain.replace(/(?<!#)\b((?:swsh|sm|xy|bw|dp|hgss|svp)\d+)\b/i, "#$1") : plain;
    // Keep the same markers as Find. A genuinely printed "No. 1 Trainer"
    // is part of the name, and a marked 2016 is never the release year.
    const token = /(?:#|\bno\.(?!\s*\d+\s+trainer\b)|\bnumber\b)\s*([a-z]{0,5}\d+[a-z]?(?:\s*\/\s*[a-z]{0,5}\d+[a-z]?)?)\b|\b([a-z]{0,5}\d+[a-z]?\s*\/\s*[a-z]{0,5}\d+[a-z]?|(?:tg|gg)\d+)\b/i;
    // Find already rejected conflicting numbers. Ignore a labeled score in
    // either position only if a separate collector number survives.
    const cleaned = words.replace(/\b(?:\d|10)\s*\/\s*10\s+(?:condition|centering)\b/gi,
        (rating, at) => /(?:#|\bno\.|\bnumber)\s*$/i.test(words.slice(0, at)) ? rating : " ");
    const description = token.test(cleaned) ? cleaned : words;
    const collector = token.exec(description);
    // In "2003 Charizard 100/97 EX Dragon", the number separates the
    // printed name from the series. Keep any real ex before the number.
    const before = collector ? description.slice(0, collector.index).trim() : description;
    const after = collector ? description.slice(collector.index + collector[0].length).trim() : "";
    // Move only a contiguous set phrase. Keep the year and finish in
    // the text sent to printingOptions even when they follow the set.
    const suffix = after.replace(NOISE, " ").trim();
    const set = suffix && before.replace(NOISE, " ").trim() && after.includes(suffix) && /\b(?:19|20)\d{2}\b/.test(before + " " + after) ? suffix : null;
    const name = [before, set ? after.replace(set, " ") : after].join(" ").replace(/\s+/g, " ").trim();
    const number = (collector?.[1] ?? collector?.[2])?.replace(/\s/g, "") ?? null;
    const options = name ? await printings({ name, number, set }, signal) : [];
    const grader = slab?.[1]!.toUpperCase() as "PSA" | undefined;
    return { input: tidied.text, options, target: slab ? { kind: "graded", grader: grader!, grade: slab[2]!, qualifier: null } : null, notes: tidied.notes, truncated: false };
}

const setWords = (text: string) => text.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-z0-9]+/g, " ").trim().split(" ").filter(Boolean);
/** Whether every typed word is in the catalog's words: "151" in "SV: Scarlet & Violet 151", "base" in "Base Set". */
export const setNames = (catalogSet: string, typed: string) => { const have = new Set(setWords(catalogSet)); return setWords(typed).every(word => have.has(word) || word === "set"); };

// Fallback for unsupported slab labels. Separate a known species plus
// printed suffix from the set without abandoning any remaining words.
const speciesNames = new Set(POKEMON_NAMES.map(name => name.toLowerCase()));
function datedWords(text: string) {
    // Owner names and trainer titles can precede this full set label without a number separator.
    const classic = /^(.+?)\s+(Celebrations\s*:?\s+Classic Collection)$/i.exec(text);
    if (classic) return { name: classic[1]!, set: classic[2] };
    const words = text.split(" ");
    const start = /^(?:mega|m)$/i.test(words[0]!) ? 1 : 0;
    for (let length = Math.min(start + 4, words.length); length > start; length--) {
        if (!speciesNames.has(words.slice(start, length).join(" ").toLowerCase())) continue;
        if (start && /^[xy]$/i.test(words[length] ?? "") && /^ex$/i.test(words[length + 1] ?? "")) length++;
        if (/^(?:ex|gx|v|vmax|vstar|v-union|lv\.x)$/i.test(words[length] ?? "")) length++;
        if (/^\(delta species\)$/i.test(words.slice(length, length + 2).join(" "))) length += 2;
        return { name: words.slice(0, length).join(" "), set: words.slice(length).join(" ") || undefined };
    }
    return { name: text, set: undefined };
}

/** The printings a scanned or typed card could be: one per catalog record and finish. */
export async function printingOptions(card: CardQuery, signal?: AbortSignal, resolve = resolvePkmnPricesCatalog, resolveYear = resolveCatalog, get = pkmnPricesGet): Promise<PrintingOption[]> {
    if (!card.name?.trim()) throw new ValueInputError("The card's name is needed to find its printing.");
    // Finishes and editions come from the record's own price variants (one cached call each), never guessed:
    // a Shadowless record prices 1st Edition and Unlimited separately, so each is its own choice.
    const options = (choices: CatalogChoice[]) => startPrintings(choices, get);
    return scoped(signal, "check-value", CREDIT_CAPS.find, async () => {
        // "1999 Charizard holo": only TCGdex knows release years. Find the printing there, then its PKMNPrices record.
        const words = card.name.normalize("NFKC");
        let year: number | null;
        try { year = card.datedChoice?.year ?? (numberedPromo(card) ? null : requestedYear(words)); }
        catch (error) {
            if (error instanceof SearchInputError) throw new ValueInputError(error.message);
            throw error;
        }
        if (year) {
            const cleaned = words.replace(NOISE, " ").replace(/\s+/g, " ").trim();
            const split = !card.set && !card.datedChoice ? datedWords(cleaned) : null;
            const name = card.datedChoice?.name ?? split?.name ?? cleaned;
            const set = card.set || split?.set;
            const finish = /\breverse\b/i.test(words) ? "reverse-holo" : /\bnon[\s-]?holo\b/i.test(words) ? "non-holo" : /\bholo/i.test(words) ? "holo" : undefined;
            // Reuse the planner's dated evidence. A miss must not fan out into
            // looser name-only lookups or an unrelated card's detail reads.
            const dated = card.datedChoice || !name ? null : await valueCatalog({ name, year, ...(finish && { finish }),
                ...(card.number && { number: card.number }), ...(set && { set }) }, { signal }, resolveYear);
            checkDatedCatalog(dated?.status);
            const found: PrintingOption[] = [];
            for (const choice of card.datedChoice ? [card.datedChoice] : dated?.candidates.slice(0, 4) ?? []) {
                if (!matchesRequest({ name, set, number: card.number }, choice, year)) continue;
                const record = !card.datedChoice && choice.catalogId.startsWith("pkmnprices-") ? { candidates: [choice] }
                    : await resolve(priceQuery(choice, set || choice.set, card.number), signal);
                const matching = (record?.candidates ?? []).filter(item => (item.year == null || item.year === year) && matchesDatedCard(choice, item));
                found.push(...(await options(matching)).filter(option =>
                    (!finish || option.finish === finish) && matchesDatedOption(choice, option, card.number)));
            }
            const unique = found.filter((item, index) => found.findIndex(other => other.catalogId === item.catalogId && other.finish === item.finish && other.firstEdition === item.firstEdition) === index);
            return unique;
        }
        // Records with no set total. A promo never has one, so it isn't the card of a full fraction.
        const withoutTotal = async (query: CardQuery) => ((await resolve({ name: query.name, number: query.number!, totalMissing: true }, signal))?.candidates ?? [])
            .filter(choice => !/\bpromos?\b/i.test(choice.set) && (!query.set || setNames(choice.set, query.set)));
        if (card.totalMissing) return card.number?.includes("/") ? await options(await withoutTotal(card)) : [];
        const undated = numberedPromo(card) ? { ...card, name: card.name.replace(NOISE, " ").replace(/\s+/g, " ").trim() || card.name } : card;
        for (const query of catalogQueries(undated)) {
            const found = await resolve({ name: query.name, ...(query.number && { number: query.number }), ...(query.set && { set: query.set }),
                // With its set and full number typed, "Umbreon 17/17" doesn't need the "Star".
                ...(query.set && query.number?.includes("/") && { formOptional: true }) }, signal);
            // The catalog matches loosely: every word asked for ("charizard ex" in "151") must be in the card's name or set.
            const candidates = (found?.candidates ?? []).filter(choice => setNames(`${choice.name} ${choice.set}`, `${query.name.replace(NOISE, " ")} ${query.set ?? ""}`));
            if (candidates.length) return await options(onlyReprints(candidates, card.number, `${card.name} ${card.set ?? ""}`)
                ? [...await withoutTotal({ ...query, set: query.set ?? card.set }), ...candidates] : candidates);
        }
        return card.set && card.number?.includes("/") ? await options(await withoutTotal(card)) : [];
    });
}
