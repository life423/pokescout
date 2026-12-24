import { SLAB_TEXT, typedSlab } from "../../shared/card-search.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { popularBatch, popularQuery } from "../../shared/flips.ts";
import { setKey, setSearchNames } from "../../shared/sets.ts";
import { createLimiter } from "../lib/concurrency.ts";
import { ProviderError } from "../lib/http.ts";
import { popularCards, type PopularCard } from "../movers/popular.ts";
import { PricingProviderError } from "../pricing/errors.ts";
import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { finishesOf, priceVariants } from "../pricing/printing-variants.ts";
import { PriceResearchBudgetError } from "../pricing/research-budget.ts";
import { printedCatalogName } from "../search/pkmnprices-catalog.ts";
import { parseConditionPrices } from "../value/market-data.ts";
import { findCardForValue, hasFirstEdition, printingFrom, printingOptions } from "../value/service.ts";
import { FLIP_CONDITIONS } from "../../shared/flips.ts";
import { type FlipKind, type FlipPrinting } from "./match.ts";
import { byWorth, FLIP_CARDS, type FlipCandidate } from "./search.ts";

// What a flip search covers: a set's most valuable cards, or the card that was typed.
// PKMNPrices charges one credit per row, so a set costs its rows and one record per card.

/** A cheaper card can't clear the smallest useful profit after postage and fees. */
export const MIN_CARD_PRICE = 20;
/** Subsets the catalog files as sets of their own, though they came in the same packs. */
const SUBSETS = ["galarian gallery", "trainer gallery", "classic collection", "shiny vault", "radiant collection"];
export interface FlipCatalog { label: string; target: FlipKind; cards: FlipCandidate[]; /** Some cards couldn't be looked up. */ partial?: boolean; /** The search for the next batch, when there is one. */ next?: string }
export interface CatalogDependencies { popular: typeof popularCards; get: (path: string, maxAgeHours?: number) => Promise<unknown>; find: typeof findCardForValue; printings: typeof printingOptions }

type Row = Record<string, any>;
const rows = (body: unknown): Row[] => {
    const data = (body as { data?: unknown } | null)?.data;
    if (!Array.isArray(data)) throw new ProviderError("The card catalog returned an unexpected list.");
    return data.filter(row => row && typeof row === "object" && Number.isSafeInteger(row.id));
};

/** Whether every variant the catalog lists of this card has the same foil finish. */
function onlyFoil(detail: unknown): boolean {
    const { prices } = detail as Row, variants = priceVariants(detail);
    return variants.length > 0 && variants.every(({ finish }) => finish === variants[0]!.finish && finish !== "non-holo") &&
        new Set((prices as Row[]).map(row => String(row?.variant).trim())).size === variants.length;
}
/** Every printing of a card the catalog prices, with its price in each condition. */
export function pricedPrintings(detail: unknown): FlipPrinting[] {
    const foil = onlyFoil(detail);
    return finishesOf(detail).flatMap(finish => [false, ...hasFirstEdition(detail, finish) ? [true] : []].map(first => {
        const printing = printingFrom(detail, finish, first);
        printing.name = printedCatalogName({ ...detail as Row, name: printing.name });
        const guide: Partial<Record<ConditionCode, number>> = {};
        for (const { condition, price } of parseConditionPrices(detail, printing.variant)) if ((FLIP_CONDITIONS as readonly string[]).includes(condition)) guide[condition] = price;
        return { printing: foil ? { ...printing, onlyFoil: true as const } : printing, guide };
    })).filter(({ guide }) => Object.values(guide).some(price => price >= MIN_CARD_PRICE));
}

/** Looks each card up, leaving out the ones that fail. A limit answers every later lookup the same way, so none start after it.
 * Fails only when nothing could be looked up. */
async function readCards<T>(items: readonly T[], read: (item: T) => Promise<FlipCandidate | null>, signal?: AbortSignal): Promise<{ cards: FlipCandidate[]; missed: number }> {
    const limit = createLimiter(8), failures: unknown[] = [];
    let stopped = false, missed = 0;
    const found = await Promise.all(items.map(item => limit(async () => {
        signal?.throwIfAborted();
        if (stopped) { missed++; return null; }
        try { return await read(item); }
        catch (error) {
            signal?.throwIfAborted();
            failures.push(error);
            missed++;
            if (error instanceof PriceResearchBudgetError || error instanceof PricingProviderError && error.kind !== "TEMPORARY") stopped = true;
            return null;
        }
    })));
    const cards = found.filter(card => card !== null);
    if (!cards.length && failures.length) throw failures[0];
    return { cards, missed };
}
/** The English sets from 1999 to 2003, whose cards the fast-selling list mostly leaves out: each sells less often, but its auctions get fewer bidders. */
const VINTAGE_SETS = ["Base Set", "Base Set (Shadowless)", "Jungle", "Fossil", "Base Set 2", "Team Rocket", "Gym Heroes", "Gym Challenge", "Neo Genesis", "Neo Discovery", "Neo Revelation", "Neo Destiny", "Legendary Collection", "Expedition", "Aquapolis", "Skyridge", "WoTC Promo"];
/** Each set's priciest cards. A set costs a credit for each, once a day. */
const VINTAGE_PER_SET = 30, MIN_VINTAGE_PRICE = 75;
/** A card already known by its catalog id. */
export interface CatalogCard { cardId: number; tcgplayerId: string }
/** The older cards worth an auction search, a set at a time. A set that can't be read is only missing. */
export async function vintageCards(get: CatalogDependencies["get"] = pkmnPricesGet, signal?: AbortSignal): Promise<CatalogCard[]> {
    const limit = createLimiter(3), found = await Promise.all(VINTAGE_SETS.map(name => limit(async () => {
        signal?.throwIfAborted();
        try {
            const keys = setSearchNames(name).map(setKey);
            const sets = rows(await get("/sets?" + new URLSearchParams({ name, language: "English", per_page: "8", page: "1" }), 24 * 7)).filter(row => typeof row.name === "string" && keys.includes(setKey(row.name)));
            // The Shadowless Base Set differs from Base Set only in the brackets, which a set's key leaves out.
            const set = sets.find(row => row.name.toLowerCase() === name.toLowerCase()) ?? sets.find(row => /shadowless/i.test(row.name) === /shadowless/i.test(name));
            if (!set) return [];
            return rows(await get("/cards?" + new URLSearchParams({ set_id: String(set.id), language: "English", currency: "usd",
                condition: "Near Mint", min_price: String(MIN_VINTAGE_PRICE), sort: "price_desc", per_page: String(VINTAGE_PER_SET), page: "1" }), 24));
        } catch (error) {
            signal?.throwIfAborted();
            if (error instanceof PriceResearchBudgetError || error instanceof PricingProviderError && error.kind !== "TEMPORARY") throw error;
            return [];
        }
    })));
    return found.flat().map(row => ({ cardId: row.id as number, tcgplayerId: String(row.tcg_player_id) }));
}
/** The Shadowless record of a Base Set card, which sellers often list as Unlimited. Null when the catalog has no price for it. */
export async function shadowlessTwin({ name, number, finish }: FlipPrinting["printing"], signal?: AbortSignal, { get, printings }: Pick<CatalogDependencies, "get" | "printings"> = { get: pkmnPricesGet, printings: printingOptions }): Promise<FlipPrinting | null> {
    const option = (await printings({ name, number, set: "Base Set (Shadowless)" }, signal)).find(({ set }) => /shadowless/i.test(set));
    if (!option) return null;
    const entries = pricedPrintings(await get(`/cards/${option.catalogId.split("-")[1]}?currency=usd`, 24));
    return entries.find(({ printing }) => printing.edition === "shadowless" && printing.finish === finish && printing.number === number) ?? null;
}
/** Fast-selling cards with every printing's catalog price, busiest first. */
export async function popularCandidates(cards: readonly (PopularCard | CatalogCard)[], get: CatalogDependencies["get"] = pkmnPricesGet, signal?: AbortSignal): Promise<{ cards: FlipCandidate[]; missed: number }> {
    const plain = (label: string) => label.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    return readCards(cards, async card => {
        if ("cardId" in card) {
            const printings = pricedPrintings(await get(`/cards/${card.cardId}?currency=usd`, 24));
            return printings.length ? { cardId: card.cardId, printings } : null;
        }
        const { tcgplayerId, printing } = card;
        // The same request the Movers pictures make, so its week-long cache usually answers.
        const [row] = rows(await get("/cards?" + new URLSearchParams({ tcg_player_id: tcgplayerId, per_page: "1", page: "1" }), 24 * 7));
        if (!row || String(row.tcg_player_id) !== tcgplayerId) return null;
        const printings = pricedPrintings(await get(`/cards/${row.id}?currency=usd`, 24));
        const only = printings.filter(entry => plain(entry.printing.variant) === plain(printing)).map(entry => entry.printing.variant);
        return printings.length ? { cardId: row.id, printings, ...(only.length && { only }) } : null;
    }, signal);
}
/** The cards that sell most often, whatever their set: the 22 busiest, or a later batch of them. */
async function popularCatalog(batch: number, get: CatalogDependencies["get"], popular: typeof popularCards, signal?: AbortSignal): Promise<FlipCatalog> {
    const all = await popular(), from = (batch - 1) * FLIP_CARDS;
    const { cards, missed } = await popularCandidates(all.slice(from, from + FLIP_CARDS), get, signal);
    return { label: "popular cards", target: { kind: "raw" }, cards: byWorth(cards), ...(missed > 0 && { partial: true }), ...(from + FLIP_CARDS < all.length && { next: popularQuery(batch + 1) }) };
}

export async function flipCatalog(query: string, signal?: AbortSignal, { get, find, printings: exact, popular }: CatalogDependencies = { popular: popularCards, get: pkmnPricesGet, find: findCardForValue, printings: printingOptions }): Promise<FlipCatalog> {
    const batch = popularBatch(query);
    if (batch !== null) return popularCatalog(batch, get, popular, signal);
    const slab = typedSlab(query), text = query.replace(SLAB_TEXT, " ").replace(/\s+/g, " ").trim();
    let target: FlipKind = slab ? { kind: "graded", ...slab, qualifier: null } : { kind: "raw" };
    // "Celebrations: Classic Collection" keeps both halves here; elsewhere the part before a colon is a set code.
    const names = (name: string) => [setKey(name), setKey(name.replace(/:/g, " "))];
    // The catalog may keep the short name ("Expedition") or leave out the series ("Dragon" for "EX Dragon").
    const written = [...new Set([...setSearchNames(text), ...setSearchNames(text.replace(/^ex\s+/i, ""))])], keys = written.map(setKey);
    const wantedSets = keys.flatMap(key => [key, ...SUBSETS.map(subset => `${key} ${subset}`)]);
    let sets: Row[] = [];
    for (const name of written) {
        sets = rows(await get("/sets?" + new URLSearchParams({ name, language: "English", per_page: "8", page: "1" }), 24 * 7))
            .filter(set => typeof set.name === "string" && names(set.name).some(key => wantedSets.includes(key)));
        if (sets.length) break;
    }
    signal?.throwIfAborted();
    let label = query, ids: number[], wanted: ((entry: FlipPrinting) => boolean) | null = null;
    if (sets.length) {
        label = String((sets.find(set => keys.includes(setKey(set.name))) ?? sets[0]!).name).replace(/^[a-z0-9]+:\s*/i, "");
        const lists = await Promise.all(sets.map(set => get("/cards?" + new URLSearchParams({ set_id: String(set.id), language: "English", currency: "usd",
            condition: "Near Mint", min_price: String(MIN_CARD_PRICE), sort: "price_desc", per_page: String(Math.ceil(FLIP_CARDS / sets.length)), page: "1" }), 24)));
        ids = lists.flatMap(list => rows(list).map(row => row.id as number));
    } else {
        // "Umbreon VMAX 215/203" already says which card; anything looser goes to the finder, which may use AI.
        const typed = /^(.*?\S)\s+#?([a-z]*\d+[a-z]*\s*\/\s*[a-z]*\d+[a-z]*)$/i.exec(text);
        let options = typed ? await exact({ name: typed[1]!, number: typed[2]! }, signal) : [];
        if (!options.length) {
            const found = await find(query, signal);
            options = found.options;
            if (found.target?.kind === "graded") target = found.target;
        }
        label = options[0]?.name ?? query;
        ids = options.map(option => Number(option.catalogId.split("-")[1]));
        wanted = ({ printing }) => options.some(option => option.catalogId === printing.catalogId && option.finish === printing.finish && option.firstEdition === (printing.edition === "first-edition"));
    }
    const { cards, missed } = await readCards([...new Set(ids)], async cardId => {
        const printings = pricedPrintings(await get(`/cards/${cardId}?currency=usd`, 24));
        // Printings that weren't asked for stay, so their listings aren't taken for the one that was.
        return { cardId, printings, ...(wanted && { only: printings.filter(wanted).map(entry => entry.printing.variant) }) };
    }, signal);
    return { label, target, cards: byWorth(cards.filter(card => card.printings.length && card.only?.length !== 0)).slice(0, FLIP_CARDS), ...(missed > 0 && { partial: true }) };
}
