import { pkmnPricesGet } from "../pricing/pkmnprices.ts";
import { CONDITION_ORDER, type ConditionPrice, type DailyPrice, type DailyVolume, type SaleType, type SoldSale } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";

// PKMNPrices reads for the card value. Every call goes through the existing cached,
// accounted transport (pricing/pkmnprices.ts). Contract: https://www.pkmnprices.com/docs
//  GET /cards/:id                  TCGplayer market price per condition and printing (daily)
//  GET /cards/:id/listings/ebay    individual eBay sold sales, newest first, 20 a page (read into sales-store.ts)
//  GET /cards/:id/sales/volume     PKMNPrices' own daily eBay sale counts and medians

type Get = (path: string, maxAgeHours?: number) => Promise<unknown>;
type Json = Record<string, any>;
const object = (value: unknown): value is Json => value !== null && typeof value === "object" && !Array.isArray(value);
const positive = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value > 0;
const day = (value: unknown): string | null => typeof value === "string" && /^\d{4}-\d{2}-\d{2}/.test(value) && Number.isFinite(Date.parse(value.slice(0, 10))) ? value.slice(0, 10) : null;

/** Sold pages and volume are saved for 6 hours. */
export const SOLD_PAGE_HOURS = 6;

const CONDITION_NAMES: Record<string, ConditionCode> = { "near mint": "NM", "lightly played": "LP", "moderately played": "MP", "heavily played": "HP", damaged: "DMG" };
export const sameVariant = (left: string, right: string) => left.trim().toLowerCase() === right.trim().toLowerCase();

/** TCGplayer's current market price for each condition of one printing. */
export function parseConditionPrices(detail: unknown, variant: string): ConditionPrice[] {
    if (!object(detail) || !Array.isArray(detail.prices)) return [];
    const found = new Map<ConditionCode, ConditionPrice>();
    for (const row of detail.prices) {
        if (!object(row) || row.source !== "tcgplayer" || row.currency !== "USD" || typeof row.variant !== "string" || !sameVariant(row.variant, variant) || !positive(row.market_price)) continue;
        const condition = CONDITION_NAMES[String(row.condition ?? "").trim().toLowerCase()];
        if (!condition) continue;
        const asOf = typeof row.created_at === "string" ? row.created_at : "";
        const held = found.get(condition);
        if (held && held.asOf >= asOf) continue;
        found.set(condition, { condition, price: row.market_price, asOf });
    }
    return CONDITION_ORDER.flatMap(condition => found.get(condition) ?? []);
}

const SALE_TYPES = new Set(["auction", "fixed_price", "best_offer_accepted"]);
/** One sold row. A row PKMNPrices left without a printing label keeps variant null: the printing layer (printing.ts) decides it. */
export function parseSale(row: unknown): SoldSale | null {
    if (!object(row) || !Number.isSafeInteger(row.id) || typeof row.title !== "string" || row.title.length > 500 || !positive(row.price) ||
        typeof row.currency !== "string" || !(row.variant == null || typeof row.variant === "string")) return null;
    const soldOn = day(row.sold_at);
    if (!soldOn) return null;
    let url: string | null = null, itemId: string | null = null;
    if (typeof row.listing_url === "string") {
        try {
            const parsed = new URL(row.listing_url);
            const match = /^\/itm\/(?:[^/]+\/)?(\d{9,15})\/?$/.exec(parsed.pathname);
            if (parsed.protocol === "https:" && /^(?:www\.)?ebay\.com$/.test(parsed.hostname) && match) {
                // eBay sends an ended listing to a similar live one unless asked not to (nordt, orig_cvip).
                url = `https://www.ebay.com/itm/${match[1]}?nordt=true&orig_cvip=true`; itemId = match[1]!;
            }
        } catch { /* no link */ }
    }
    // Every sale shown must open its own sold listing; one PKMNPrices sent without a usable eBay link isn't used.
    if (!url) return null;
    return { id: row.id, title: row.title.trim(), price: Math.round(row.price * 100) / 100, currency: row.currency, soldOn,
        saleType: SALE_TYPES.has(row.sale_type) ? row.sale_type as SaleType : null,
        grader: typeof row.grader === "string" ? row.grader.toUpperCase() : null, grade: row.grade == null ? null : String(row.grade),
        qualifier: typeof row.grade_qualifier === "string" ? row.grade_qualifier : null, variant: typeof row.variant === "string" && row.variant.trim() ? row.variant.trim() : null,
        attribution: ["exact", "shared"].includes(row.attribution) ? row.attribution : "unknown",
        sellerCountry: typeof row.seller_country === "string" ? row.seller_country.toUpperCase() : null, url, itemId };
}

export async function loadConditionPrices(cardId: number, variant: string, get: Get = pkmnPricesGet): Promise<ConditionPrice[]> {
    return parseConditionPrices(await get(`/cards/${cardId}?currency=usd`, 24), variant);
}

/** PKMNPrices' daily eBay sale counts for one printing, raw or graded. Independent of our filters. */
export function parseVolume(body: unknown, variant: string, graded: boolean, unlabeled = false): DailyVolume[] {
    if (!object(body) || !Array.isArray(body.data)) return [];
    const days = new Map<string, { sales: number; priced: number; total: number }>();
    for (const row of body.data) {
        const date = object(row) ? day(row.date) : null;
        if (!date || row.currency !== "USD" || !(typeof row.variant === "string" ? sameVariant(row.variant, variant) : unlabeled && row.variant == null) || row.graded !== graded ||
            !Number.isSafeInteger(row.sales) || row.sales < 0) continue;
        // An unfiltered read has a row per variant each day: this printing's labeled and unlabeled rows add up,
        // and the day's median is theirs weighted by sales.
        const known = days.get(date) ?? { sales: 0, priced: 0, total: 0 };
        known.sales += row.sales;
        if (positive(row.median) && row.sales > 0) { known.priced += row.sales; known.total += row.median * row.sales; }
        days.set(date, known);
    }
    return [...days.entries()].map(([date, item]) => ({ date, sales: item.sales, median: item.priced ? Math.round(item.total / item.priced * 100) / 100 : null }))
        .sort((a, b) => a.date.localeCompare(b.date));
}

export const VOLUME_PERIODS = [30, 90, 180, 365] as const;
/** Each day is one row and one credit (400 at most a call). Unfiltered (`unlabeled`), a day can have a row per variant, so read up to twice as many. */
export async function loadVolume(cardId: number, variant: string, graded: boolean, periodDays: typeof VOLUME_PERIODS[number], get: Get = pkmnPricesGet, unlabeled = false): Promise<DailyVolume[]> {
    const params = new URLSearchParams({ currency: "usd", period: `${periodDays}d`, graded: String(graded), ...!unlabeled && { variant }, limit: String(Math.min(400, (periodDays + 5) * (unlabeled ? 2 : 1))) });
    return parseVolume(await get(`/cards/${cardId}/sales/volume?${params}`, SOLD_PAGE_HOURS), variant, graded, unlabeled);
}

const HISTORY_NAMES: Record<ConditionCode, string> = { NM: "Near Mint", LP: "Lightly Played", MP: "Moderately Played", HP: "Heavily Played", DMG: "Damaged" };
/** TCGplayer's daily market price for one printing and condition, oldest first. */
export function parseConditionHistory(body: unknown, variant: string, condition: ConditionCode): DailyPrice[] {
    if (!object(body) || !Array.isArray(body.data)) return [];
    const days = new Map<string, DailyPrice>();
    for (const row of body.data) {
        if (!object(row) || row.source !== "tcgplayer" || (row.currency ?? "USD").toUpperCase() !== "USD") continue;
        if (typeof row.variant === "string" && !sameVariant(row.variant, variant)) continue;
        if (CONDITION_NAMES[String(row.condition ?? "").trim().toLowerCase()] !== condition) continue;
        const date = day(row.date), price = positive(row.avg) ? row.avg : positive(row.market_price) ? row.market_price : null;
        if (date && price !== null && !days.has(date)) days.set(date, { date, price });
    }
    return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}
export async function loadConditionHistory(cardId: number, variant: string, condition: ConditionCode, periodDays: typeof VOLUME_PERIODS[number], get: Get = pkmnPricesGet): Promise<DailyPrice[]> {
    const found: DailyPrice[] = [];
    // One row a day; a year may come back over a few pages.
    for (let page = 1; page <= 4; page++) {
        const params = new URLSearchParams({ currency: "usd", period: `${periodDays}d`, variant, condition: HISTORY_NAMES[condition], limit: String(periodDays + 5), page: String(page) });
        const body = await get(`/cards/${cardId}/prices/history?${params}`, 12);
        found.push(...parseConditionHistory(body, variant, condition));
        const pages = object(body) && object(body.pagination) ? Number(body.pagination.total_pages) : 1;
        if (!(page < pages)) break;
    }
    return found.filter((item, index) => found.findIndex(other => other.date === item.date) === index).sort((a, b) => a.date.localeCompare(b.date));
}
