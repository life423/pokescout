import { randomUUID } from "node:crypto";
import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { withPriceResearchSignal } from "../pricing/research-budget.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { catalogEdition, pkmnCatalogImage, resolvePkmnPricesCatalog } from "../search/pkmnprices-catalog.ts";
import { resolveCatalog } from "../search/catalog.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";
import type { CardPrinting, CardValue, DailyVolume, ValueTarget } from "../../shared/market-value.ts";
import { checkSales, identityProblem } from "./clean.ts";
import { estimateValue } from "./estimate.ts";
import { loadSoldSales, loadVolume, parseConditionPrices, VOLUME_PERIODS } from "./market-data.ts";
import { checkTitles } from "./title-check.ts";

// One card's value from its exact printing and a grade or condition. Usable on any card in the
// app (a catalog pick, a search result) and after a photo scan.

type Json = Record<string, any>;
const object = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
type Finish = CardPrinting["finish"];

export class ValueInputError extends Error {}

const FINISH_VARIANTS: Record<Finish, RegExp> = {
    holo: /^(?:(?:1st|first) edition |unlimited )?holo(?:foil| foil)?$/,
    "reverse-holo": /^(?:(?:1st|first) edition |unlimited )?reverse holo(?:foil| foil)?$/,
    "non-holo": /^(?:(?:1st|first) edition |unlimited )?(?:normal|non holo|non holofoil|non foil)$/,
};
/** The catalog's own variant label for a finish, as its prices name it. */
export function variantFor(detail: unknown, finish: Finish, firstEdition = false): string | null {
    if (!object(detail) || !Array.isArray(detail.prices)) return null;
    const labels = new Set<string>();
    for (const row of detail.prices) {
        if (!object(row) || typeof row.variant !== "string") continue;
        const normalized = row.variant.trim().toLowerCase().replace(/[-_]/g, " ").replace(/\s+/g, " ");
        if (FINISH_VARIANTS[finish].test(normalized)) labels.add(row.variant.trim());
    }
    const first = [...labels].filter(label => /\b(?:1st|first)\b/i.test(label));
    if (firstEdition) return first.length === 1 ? first[0]! : null;
    if (labels.size === 1) return [...labels][0]!;
    // Shadowless records price "1st Edition Holofoil" and "Unlimited Holofoil" side by side: unlimited is the default.
    const unlimited = [...labels].filter(label => !/\b(?:1st|first)\b/i.test(label));
    return unlimited.length === 1 ? unlimited[0]! : null;
}
/** Whether this finish also has a separately priced 1st Edition (Shadowless records do). */
export function hasFirstEdition(detail: unknown, finish: Finish): boolean {
    return variantFor(detail, finish, true) !== null && variantFor(detail, finish) !== null && variantFor(detail, finish, true) !== variantFor(detail, finish);
}
export function finishesOf(detail: unknown): Finish[] {
    return (Object.keys(FINISH_VARIANTS) as Finish[]).filter(finish => variantFor(detail, finish));
}

export function printingFrom(detail: unknown, finish: Finish, firstEdition = false): CardPrinting {
    if (!object(detail) || !Number.isSafeInteger(detail.id) || typeof detail.name !== "string" || !object(detail.set) || typeof detail.set.name !== "string")
        throw new ValueInputError("That card is not in the price catalog.");
    const variant = variantFor(detail, finish, firstEdition);
    if (!variant) throw new ValueInputError(firstEdition ? "That card has no 1st Edition prices." : "That card has no prices in this finish.");
    const local = String(detail.number ?? "").replace(/^0+(?=\d)/, ""), total = detail.total_set_number ? String(detail.total_set_number) : "";
    return { catalogId: `pkmnprices-${detail.id}`, cardId: detail.id, name: detail.name, number: total ? `${local}/${total}` : local, set: detail.set.name,
        finish, edition: firstEdition ? "first-edition" : catalogEdition(detail.set.name) ?? null, variant, image: pkmnCatalogImage(detail.image_url) ?? null };
}

// Each lookup is its own accounting scope: its PKMNPrices reads and AI checks are recorded,
// and capped, under a fresh id, so a busy card or a long session never runs into a shared limit.
function scoped<T>(signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
    const searchId = randomUUID();
    return withProviderContext({ searchId }, () => withAiUsageContext({ searchId }, () => withPriceResearchSignal(signal, work)));
}
const cardId = (catalogId: string) => {
    const match = /^pkmnprices-(\d{1,10})$/.exec(catalogId);
    if (!match) throw new ValueInputError("Choose a card from the price catalog.");
    return Number(match[1]);
};

export interface ValueRequest { catalogId: string; finish?: Finish; firstEdition?: boolean; target: ValueTarget; today?: string }

export async function valueCard(request: ValueRequest, signal?: AbortSignal, deps = { get: pkmnPricesGet, titles: checkTitles }): Promise<CardValue> {
    const id = cardId(request.catalogId);
    return scoped(signal, async () => {
        const detail = await deps.get(`/cards/${id}?currency=usd`, 24);
        const finishes = finishesOf(detail);
        const finish = request.finish ?? (finishes.length === 1 ? finishes[0] : undefined);
        if (!finish) throw new ValueInputError("Choose the card's finish: holo, reverse holo or non-holo.");
        const printing = printingFrom(detail, finish, request.firstEdition);
        const tcgplayer = parseConditionPrices(detail, printing.variant);
        const unlabeled = !request.firstEdition && hasFirstEdition(detail, finish);
        const { sales, complete } = await loadSoldSales(id, printing.variant, request.target, deps.get, unlabeled);
        signal?.throwIfAborted();
        const candidates = sales.filter(sale => !identityProblem(sale, printing, request.target));
        const titleCheck = await deps.titles(candidates, printing, request.target, signal);
        const checked = checkSales(sales, printing, request.target, titleCheck.verdicts);
        const today = request.today ?? new Date().toISOString().slice(0, 10);
        const estimate = estimateValue(checked, request.target, tcgplayer, today);
        const notes: string[] = [];
        if (!complete && sales.length) notes.push(`Read the ${sales.length} newest sales.`);
        if (!titleCheck.complete) notes.push("Some sale titles could not be checked by AI; the rules still applied.");
        return { printing, target: request.target, estimate, sales: checked, tcgplayer, checkedAt: new Date().toISOString(), notes };
    });
}

/** Daily eBay sale counts for the trend graph, straight from PKMNPrices. Independent of the value. */
export async function cardVolume(catalogId: string, finish: Finish, graded: boolean, periodDays: number, signal?: AbortSignal, get = pkmnPricesGet, firstEdition = false): Promise<DailyVolume[]> {
    const id = cardId(catalogId);
    const period = VOLUME_PERIODS.find(days => days === periodDays);
    if (!period) throw new ValueInputError("Choose 30, 90, 180 or 365 days.");
    return scoped(signal, async () => {
        const detail = await get(`/cards/${id}?currency=usd`, 24);
        const printing = printingFrom(detail, finish, firstEdition);
        return loadVolume(id, printing.variant, graded, period, get, !firstEdition && hasFirstEdition(detail, finish));
    });
}

export interface PrintingOption { catalogId: string; name: string; number: string; set: string; finish: Finish; firstEdition: boolean; edition: CardPrinting["edition"]; image: string | null }

type CardQuery = { name: string; number?: string | null; set?: string | null };
/** "004/102" and "4" are the same card; "TG13/TG30" is "tg13". */
const localNumber = (number: string) => number.split("/")[0]!.trim().toLowerCase().replace(/^0+(?=\w)/, "");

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
        // Short names first: most card names are one or two words, and the rest is the set.
        for (let split = 1; split < words.length && tries.length < 4; split++)
            tries.push({ name: words.slice(0, split).join(" "), number, set: words.slice(split).join(" ") });
        if (words.length > 1 && tries.length < 4) tries.push({ name: words[0]!, number, set: null });
    }
    const seen = new Set<string>();
    return tries.filter(query => { const key = JSON.stringify([query.name.toLowerCase(), query.number, query.set?.toLowerCase() ?? null]); if (seen.has(key)) return false; seen.add(key); return true; }).slice(0, 4);
}

/** The printings a scanned or typed card could be: one per catalog record and finish. */
export async function printingOptions(card: CardQuery, signal?: AbortSignal, resolve = resolvePkmnPricesCatalog, resolveYear = resolveCatalog, get = pkmnPricesGet): Promise<PrintingOption[]> {
    if (!card.name?.trim()) throw new ValueInputError("The card's name is needed to find its printing.");
    // Finishes and editions come from the record's own price variants (one cached call each), never guessed:
    // a Shadowless record prices 1st Edition and Unlimited separately, so each is its own choice.
    const options = async (choices: CatalogChoice[]): Promise<PrintingOption[]> => {
        const records = choices.filter(choice => choice.catalogId.startsWith("pkmnprices-")).slice(0, 8);
        const lists = await Promise.all(records.map(async choice => {
            const detail = await get(`/cards/${cardId(choice.catalogId)}?currency=usd`, 24).catch(() => null);
            const finishes = detail ? finishesOf(detail) : choice.finishes;
            const base = { catalogId: choice.catalogId, name: choice.name, number: choice.number, set: choice.set, image: choice.image ?? null };
            return finishes.flatMap(finish => [{ ...base, finish, firstEdition: false, edition: choice.edition ?? null },
                ...detail && hasFirstEdition(detail, finish) ? [{ ...base, finish, firstEdition: true, edition: "first-edition" as const }] : []]);
        }));
        return lists.flat();
    };
    return scoped(signal, async () => {
        // "1999 Charizard holo": only TCGdex knows release years. Find the printing there, then its PKMNPrices record.
        const year = !card.number && !card.set ? Number(card.name.match(/\b(?:19[89]\d|20[0-4]\d)\b/)?.[0]) || null : null;
        if (year) {
            const name = card.name.replace(NOISE, " ").replace(/\s+/g, " ").trim();
            const finish = /\breverse\b/i.test(card.name) ? "reverse-holo" : /\bnon[\s-]?holo\b/i.test(card.name) ? "non-holo" : /\bholo/i.test(card.name) ? "holo" : undefined;
            const dated = name ? await resolveYear({ name, year, ...(finish && { finish }) }, { signal }).catch(() => null) : null;
            const found: PrintingOption[] = [];
            for (const choice of dated?.candidates.slice(0, 4) ?? []) {
                const record = choice.catalogId.startsWith("pkmnprices-") ? { candidates: [choice] } : await resolve({ name: choice.name, number: choice.number }, signal);
                found.push(...await options((record?.candidates ?? []).filter(item => item.number && localNumber(item.number) === localNumber(choice.number))));
            }
            const unique = found.filter((item, index) => found.findIndex(other => other.catalogId === item.catalogId && other.finish === item.finish && other.firstEdition === item.firstEdition) === index);
            if (unique.length) return unique;
        }
        for (const query of catalogQueries(card)) {
            const found = await resolve({ name: query.name, ...(query.number && { number: query.number }), ...(query.set && { set: query.set }) }, signal);
            if (found?.candidates.length) return await options(found.candidates);
        }
        return [];
    });
}
