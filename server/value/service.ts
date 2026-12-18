import { randomUUID } from "node:crypto";
import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { withPriceResearchSignal } from "../pricing/research-budget.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { catalogEdition, pkmnCatalogImage, resolvePkmnPricesCatalog } from "../search/pkmnprices-catalog.ts";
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
export function variantFor(detail: unknown, finish: Finish): string | null {
    if (!object(detail) || !Array.isArray(detail.prices)) return null;
    const labels = new Set<string>();
    for (const row of detail.prices) {
        if (!object(row) || typeof row.variant !== "string") continue;
        const normalized = row.variant.trim().toLowerCase().replace(/[-_]/g, " ").replace(/\s+/g, " ");
        if (FINISH_VARIANTS[finish].test(normalized)) labels.add(row.variant.trim());
    }
    return labels.size === 1 ? [...labels][0]! : null;
}
export function finishesOf(detail: unknown): Finish[] {
    return (Object.keys(FINISH_VARIANTS) as Finish[]).filter(finish => variantFor(detail, finish));
}

export function printingFrom(detail: unknown, finish: Finish): CardPrinting {
    if (!object(detail) || !Number.isSafeInteger(detail.id) || typeof detail.name !== "string" || !object(detail.set) || typeof detail.set.name !== "string")
        throw new ValueInputError("That card is not in the price catalog.");
    const variant = variantFor(detail, finish);
    if (!variant) throw new ValueInputError("That card has no prices in this finish.");
    const local = String(detail.number ?? "").replace(/^0+(?=\d)/, ""), total = detail.total_set_number ? String(detail.total_set_number) : "";
    return { catalogId: `pkmnprices-${detail.id}`, cardId: detail.id, name: detail.name, number: total ? `${local}/${total}` : local, set: detail.set.name,
        finish, edition: catalogEdition(detail.set.name) ?? null, variant, image: pkmnCatalogImage(detail.image_url) ?? null };
}

function scoped<T>(scanId: string | undefined, signal: AbortSignal | undefined, work: () => Promise<T>): Promise<T> {
    const searchId = scanId ?? randomUUID();
    return withProviderContext({ searchId }, () => withAiUsageContext({ searchId }, () => withPriceResearchSignal(signal, work)));
}
const cardId = (catalogId: string) => {
    const match = /^pkmnprices-(\d{1,10})$/.exec(catalogId);
    if (!match) throw new ValueInputError("Choose a card from the price catalog.");
    return Number(match[1]);
};

export interface ValueRequest { catalogId: string; finish?: Finish; target: ValueTarget; scanId?: string; today?: string }

export async function valueCard(request: ValueRequest, signal?: AbortSignal, deps = { get: pkmnPricesGet, titles: checkTitles }): Promise<CardValue> {
    const id = cardId(request.catalogId);
    return scoped(request.scanId, signal, async () => {
        const detail = await deps.get(`/cards/${id}?currency=usd`, 24);
        const finishes = finishesOf(detail);
        const finish = request.finish ?? (finishes.length === 1 ? finishes[0] : undefined);
        if (!finish) throw new ValueInputError("Choose the card's finish: holo, reverse holo or non-holo.");
        const printing = printingFrom(detail, finish);
        const tcgplayer = parseConditionPrices(detail, printing.variant);
        const { sales, complete } = await loadSoldSales(id, printing.variant, request.target, deps.get);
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
export async function cardVolume(catalogId: string, finish: Finish, graded: boolean, periodDays: number, signal?: AbortSignal, get = pkmnPricesGet): Promise<DailyVolume[]> {
    const id = cardId(catalogId);
    const period = VOLUME_PERIODS.find(days => days === periodDays);
    if (!period) throw new ValueInputError("Choose 30, 90, 180 or 365 days.");
    return scoped(undefined, signal, async () => {
        const printing = printingFrom(await get(`/cards/${id}?currency=usd`, 24), finish);
        return loadVolume(id, printing.variant, graded, period, get);
    });
}

export interface PrintingOption { catalogId: string; name: string; number: string; set: string; finish: Finish; edition: CardPrinting["edition"]; image: string | null }

/** The printings a scanned card could be: one per catalog record and finish. */
export async function printingOptions(card: { name: string; number?: string | null; set?: string | null }, scanId?: string, signal?: AbortSignal): Promise<PrintingOption[]> {
    if (!card.name?.trim()) throw new ValueInputError("The card's name is needed to find its printing.");
    return scoped(scanId, signal, async () => {
        const resolved = await resolvePkmnPricesCatalog({ name: card.name.trim(), ...(card.number && { number: card.number }), ...(card.set && { set: card.set }) }, signal);
        // A set the photo read loosely can miss: fall back to name and number.
        const found = resolved?.candidates.length ? resolved : card.set && card.number ? await resolvePkmnPricesCatalog({ name: card.name.trim(), number: card.number }, signal) : resolved;
        return (found?.candidates ?? []).flatMap(choice => (choice.finishes.length ? choice.finishes : ["holo", "reverse-holo", "non-holo"] as Finish[]).map(finish => ({
            catalogId: choice.catalogId, name: choice.name, number: choice.number, set: choice.set, finish, edition: choice.edition ?? null, image: choice.image ?? null })));
    });
}
