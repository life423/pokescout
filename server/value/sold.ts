import { digest, printing as projectPrinting, type Observation } from "../db/observations.ts";
import { CONDITION_ORDER, mixedPrice, targetLabel, type CardPrinting, type CardValue, type SalesWindow, type SoldSummary } from "../../shared/market-value.ts";

export interface SoldSource {
    summarize(value: CardValue): Promise<SoldSummary | null>;
}
/** What JustTCG said about one condition or grade of a printing: its price, and each window's sales. */
export interface QuoteRow { condition?: string; grader?: string; grade?: number; label?: string; qualifier?: string;
    price: number | null; status: string; windows: SalesWindow[] }
export interface JustTcgSource extends SoldSource {
    /** Every English condition and grade the same reply holds for this printing, for our own records. */
    quotes(printing: Pick<CardPrinting, "variant">): Promise<QuoteRow[]>;
}

const primary = {
    async summarize({ estimate }: CardValue): Promise<SoldSummary> {
        return { source: "pkmnprices", cents: estimate.price === null ? null : Math.round(estimate.price * 100),
            estimated: estimate.estimated, salesUsed: estimate.salesUsed, windowDays: estimate.windowDays ?? 0 };
    }
} satisfies SoldSource;

export async function soldSummaries(value: CardValue, optional: SoldSource | null): Promise<SoldSummary[]> {
    const first = await primary.summarize(value);
    if (optional) {
        try {
            const other = await optional.summarize(value);
            if (other) return [first, other];
        } catch { /* The independent quote is optional. Never log provider errors containing request details. */ }
    }
    return [first];
}

interface Period { sales_count?: number | null; avg?: number | null; min?: number | null; max?: number | null }
interface Market { region: string; currency: string; price: number; price_status: string; periods?: Record<string, Period> }
interface Variant { printing: string; condition: string | null; language: string; type: string; markets: Market[];
    grading?: { company: string; grade: number; qualifier: string | null; grade_label: string | null } }
interface Product { external_ids: { tcgplayer: string }; variants: Variant[] }
const cache = new Map<string, { until: number; rows: Promise<Variant[]> }>();

async function load(id: string, key: string): Promise<Variant[]> {
    const response = await fetch("https://api.justtcg.com/v2/cards?tcgplayer_id=" + id + "&graded=include&include=periods.7d,periods.30d,periods.90d", {
        headers: { "x-api-key": key }, redirect: "error", signal: AbortSignal.timeout(12000)
    });
    if (!response.ok) return [];
    const { data } = await response.json() as { data: Product[] };
    return data.length === 1 && String(data[0]?.external_ids?.tcgplayer) === id ? data[0]!.variants : [];
}

function printing(label: string) {
    return label.toLowerCase().replace(/[-_ ]/g, "").replace(/^firstedition/, "1stedition")
        .replace(/non(?:holo(?:foil)?|foil)$/, "normal").replace(/holofoil$/, "holo")
        .replace(/^(1stedition|unlimited)normal$/, "$1");
}

// Start alongside the sales read. Share one product request across conditions and finishes.
export function justTcgSource(product: unknown, signal?: AbortSignal, key = process.env.JUSTTCG_API_KEY): JustTcgSource | null {
    const id = String(product);
    if (!key || !/^[1-9]\d*$/.test(id) || signal?.aborted) return null;
    let entry = cache.get(id);
    if (!entry || entry.until <= Date.now()) {
        if (cache.size >= 512) cache.delete(cache.keys().next().value!);
        const started = performance.now();
        const next = { until: Date.now() + 900_000, rows: load(id, key).catch(() => []) };
        void next.rows.then(rows => {
            console.info("value-timing-ms", JSON.stringify({ justTcg: Math.round(performance.now() - started) }));
            if (!rows?.length) next.until = Date.now() + 30_000;
        });
        cache.set(id, next);
        entry = next;
    }
    const pending = entry.rows;
    const matchingRows = async (variant: string) => (await pending).filter(row => (row.language || "English") === "English" && printing(row.printing) === printing(variant));
    return { async quotes({ variant }) {
        return (await matchingRows(variant)).flatMap((row): QuoteRow[] => {
            const m = market([row]), { grading } = row;
            if (!m || (row.type === "graded" ? !grading : !row.condition)) return [];
            const quote = { price: Number.isFinite(m.price) && m.price > 0 ? m.price : null, status: m.price_status,
                windows: [7, 30, 90].map(days => salesWindow(m, days)).filter(window => window.sales !== 0) };
            if (quote.price === null && !quote.windows.some(window => window.sales)) return [];
            return [row.type === "graded" ? { grader: grading!.company, grade: grading!.grade,
                ...(grading!.grade_label && { label: grading!.grade_label }), ...(grading!.qualifier && { qualifier: grading!.qualifier }), ...quote }
                : { condition: row.condition!, ...quote }];
        });
    }, async summarize(value) {
        const matching = await matchingRows(value.printing.variant);
        if (signal?.aborted) return null;
        const target = value.target;
        if (target.kind === "graded") {
            const m = market(matching.filter(row => row.type === "graded" && row.grading?.company === target.grader
                && row.grading.grade === Number(target.grade) && !row.grading.grade_label && !row.grading.qualifier && !target.qualifier));
            if (!m || m.price_status !== "current" || !Number.isFinite(m.price) || m.price <= 0) return null;
            return { source: "justtcg", estimated: true, salesUsed: 0, windowDays: 90, cents: Math.round(m.price * 100),
                periods: [salesWindow(m, 90)] };
        }
        const mix = target.condition === "any" ? value.mix : { [target.condition]: 1 };
        const all = CONDITION_ORDER.flatMap(condition => {
            const m = market(matching.filter(row => row.type === "raw" && row.condition === targetLabel({ kind: "raw", condition })));
            return m ? [{ condition, m }] : [];
        });
        if (!all.length) return null;
        const conditions = all.map(({ condition, m }) => ({ condition, windows: [7, 30].map(days => salesWindow(m, days)) }));
        const selected = target.condition === "any" ? all : all.filter(row => row.condition === target.condition);
        const current = selected.filter(({ m }) => m.price_status === "current" && Number.isFinite(m.price) && m.price > 0);
        const price = mixedPrice(current.map(({ condition, m }) => ({ condition, price: m.price })), mix);
        const periods = [7, 30].map(days => together(days, selected.map(({ m }) => salesWindow(m, days))));
        return { source: "justtcg", estimated: true, salesUsed: 0, windowDays: 0, cents: price === null ? null : Math.round(price * 100),
            periods, conditions };
    }};
}

/** The one US price of the one variant asked for. */
function market(variants: Variant[]): Market | null {
    if (variants.length !== 1) return null;
    const markets = variants[0]!.markets.filter(m => (m.region === "US" || m.region === "NA") && m.currency === "USD");
    return markets.length === 1 ? markets[0]! : null;
}

/** One row per printing and UTC day; a later lookup the same day replaces it. A window left out had no sales. */
export function quoteDayObservation(card: CardPrinting, checkedAt: string, quotes: QuoteRow[]): Observation {
    const day = checkedAt.slice(0, 10), { catalogId, variant } = card;
    return { table: "value_snapshots", key: digest(JSON.stringify(["justtcg-day", 1, catalogId, variant, day])),
        data: { kind: "justtcg-day", version: 1, day, checkedAt, printing: projectPrinting(card), variant, quotes } };
}

/** One window's sales. JustTCG leaves out a window with no sales (its counts are never 0), so a missing one means none. */
function salesWindow(market: Market, days: number): SalesWindow {
    const period = market.periods?.[days + "d"];
    const sales = market.periods && !period ? 0 : count(period);
    const price = (n?: number | null) => sales && typeof n === "number" && Number.isFinite(n) && n > 0 ? n : null;
    return { days, sales, average: price(period?.avg), low: price(period?.min), high: price(period?.max) };
}
/** Several conditions' sales in one window as one: the average is over every sale, not over the conditions. */
function together(days: number, windows: SalesWindow[]): SalesWindow {
    if (!windows.length || windows.some(window => window.sales === null)) return { days, sales: null, average: null, low: null, high: null };
    const sold = windows.filter(window => window.sales! > 0);
    const sales = sold.reduce((sum, window) => sum + window.sales!, 0);
    const all = (pick: (window: SalesWindow) => number | null) => {
        const values = sold.map(pick);
        return values.length && values.every(n => n !== null) ? values as number[] : null;
    };
    const total = all(window => window.average === null ? null : window.average * window.sales!), low = all(window => window.low), high = all(window => window.high);
    return { days, sales, average: total && Math.round(total.reduce((a, b) => a + b, 0) / sales * 100) / 100, low: low && Math.min(...low), high: high && Math.max(...high) };
}
function count(period?: Period) {
    const n = period?.sales_count;
    return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
}
