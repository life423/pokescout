import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { CONDITION_ORDER, type ConditionPrice, type DailyVolume, type SaleType, type SoldSale, type ValueTarget } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";

// PKMNPrices reads for the card value. Every call goes through the existing cached,
// accounted transport (pricing/pkmnprices.ts). Contract: https://www.pkmnprices.com/docs
//  GET /cards/:id                  TCGplayer market price per condition and printing (daily)
//  GET /cards/:id/listings/ebay    individual eBay sold sales, newest first, 20 a page
//  GET /cards/:id/sales/volume     PKMNPrices' own daily eBay sale counts and medians

type Get = (path: string, maxAgeHours?: number) => Promise<unknown>;
type Json = Record<string, any>;
const object = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
const day = (value: unknown): string | null => typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) && Number.isFinite(Date.parse(value.slice(0, 10))) ? value.slice(0, 10) : null;

/** Sold pages are saved for 6 hours; a card's three pages are about 60 credits. */
export const SOLD_PAGE_HOURS = 6;
export const MAX_SOLD_PAGES = 3;

const CONDITION_NAMES: Record<string, ConditionCode> = { "near mint": "NM", "lightly played": "LP", "moderately played": "MP", "heavily played": "HP", damaged: "DMG" };
export const sameVariant = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();

/** TCGplayer's current market price for each condition of one printing. */
export function parseConditionPrices(detail: unknown, variant: string): ConditionPrice[] {
    if (!object(detail) || !Array.isArray(detail.prices)) return [];
    const found = new Map<ConditionCode, ConditionPrice>();
    for (const row of detail.prices) {
        if (!object(row) || row.source !== "tcgplayer" || row.currency !== "USD" || typeof row.variant !== "string" || !sameVariant(row.variant, variant) || !positive(row.market_price)) continue;
        const condition = CONDITION_NAMES[String(row.condition ?? "").trim().toLowerCase()];
        if (!condition || found.has(condition)) continue;
        found.set(condition, { condition, price: row.market_price, asOf: typeof row.created_at === "string" ? row.created_at : "" });
    }
    return CONDITION_ORDER.flatMap(condition => found.get(condition) ?? []);
}

const SALE_TYPES = new Set(["auction", "fixed_price", "best_offer_accepted"]);
export function parseSale(row: unknown): SoldSale | null {
    if (!object(row) || !Number.isSafeInteger(row.id) || typeof row.title !== "string" || row.title.length > 500 || !positive(row.price) ||
        typeof row.currency !== "string" || typeof row.variant !== "string") return null;
    const soldOn = day(row.sold_at);
    if (!soldOn) return null;
    let url: string | null = null, itemId: string | null = null;
    if (typeof row.listing_url === "string") {
        try {
            const parsed = new URL(row.listing_url);
            const match = /^\/itm\/(?:[^/]+\/)?(\d{9,15})\/?$/.exec(parsed.pathname);
            if (parsed.protocol === "https:" && /^(?:www\.)?ebay\.com$/.test(parsed.hostname) && match) { url = `https://www.ebay.com/itm/${match[1]}`; itemId = match[1]!; }
        } catch { /* no link */ }
    }
    return { id: row.id, title: row.title.trim(), price: Math.round(row.price * 100) / 100, currency: row.currency, soldOn,
        saleType: SALE_TYPES.has(row.sale_type) ? row.sale_type as SaleType : null,
        grader: typeof row.grader === "string" ? row.grader.toUpperCase() : null, grade: row.grade == null ? null : String(row.grade),
        qualifier: typeof row.grade_qualifier === "string" ? row.grade_qualifier : null, variant: row.variant,
        attribution: ["exact", "shared"].includes(row.attribution) ? row.attribution : "unknown",
        sellerCountry: typeof row.seller_country === "string" ? row.seller_country.toUpperCase() : null, url, itemId };
}

/** Newest eBay sales of one printing, for a raw card or one exact grader and grade. Up to three pages. */
export async function loadSoldSales(cardId: number, variant: string, target: ValueTarget, get: Get = pkmnPricesGet): Promise<{ sales: SoldSale[]; complete: boolean }> {
    const query = new URLSearchParams({ graded: String(target.kind === "graded"), period: "180d", sort: "date_desc", limit: "20", variant });
    if (target.kind === "graded") { query.set("grader", target.grader); query.set("grade", target.grade); }
    const sales: SoldSale[] = [], seen = new Set<string>();
    let cursor: string | null = null, complete = false;
    for (let page = 0; page < MAX_SOLD_PAGES; page++) {
        const params = new URLSearchParams(query);
        if (cursor) params.set("cursor", cursor);
        const body = await get(`/cards/${cardId}/listings/ebay?${params}`, SOLD_PAGE_HOURS);
        if (!object(body) || !Array.isArray(body.data)) break;
        for (const row of body.data) { const sale = parseSale(row); if (sale) sales.push(sale); }
        const next: unknown = body.pagination?.next_cursor;
        if (!body.pagination?.has_more || typeof next !== "string" || !next || seen.has(next)) { complete = true; break; }
        seen.add(next); cursor = next;
    }
    return { sales, complete };
}

export async function loadConditionPrices(cardId: number, variant: string, get: Get = pkmnPricesGet): Promise<ConditionPrice[]> {
    return parseConditionPrices(await get(`/cards/${cardId}?currency=usd`, 24), variant);
}

/** PKMNPrices' daily eBay sale counts for one printing, raw or graded. Independent of our filters. */
export function parseVolume(body: unknown, variant: string, graded: boolean): DailyVolume[] {
    if (!object(body) || !Array.isArray(body.data)) return [];
    const days = new Map<string, DailyVolume>();
    for (const row of body.data) {
        const date = object(row) ? day(row.date) : null;
        if (!date || row.currency !== "USD" || typeof row.variant !== "string" || !sameVariant(row.variant, variant) || row.graded !== graded ||
            !Number.isSafeInteger(row.sales) || row.sales < 0) continue;
        days.set(date, { date, sales: row.sales, median: positive(row.median) ? Math.round(row.median * 100) / 100 : null });
    }
    return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

export const VOLUME_PERIODS = [30, 90, 180, 365] as const;
export async function loadVolume(cardId: number, variant: string, graded: boolean, periodDays: typeof VOLUME_PERIODS[number], get: Get = pkmnPricesGet): Promise<DailyVolume[]> {
    const params = new URLSearchParams({ currency: "usd", period: `${periodDays}d`, graded: String(graded), variant, limit: String(Math.min(400, periodDays + 5)) });
    return parseVolume(await get(`/cards/${cardId}/sales/volume?${params}`, SOLD_PAGE_HOURS), variant, graded);
}
