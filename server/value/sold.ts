import { CONDITION_ORDER, mixedPrice, targetLabel, type CardValue, type SoldSummary } from "../../shared/market-value.ts";

export interface SoldSource {
    summarize(value: CardValue): Promise<SoldSummary | null>;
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

interface Period { change_pct?: number | null; sales_count?: number | null }
interface Market { region: string; currency: string; price: number; price_status: string; change_24h_pct?: number | null; periods?: Record<string, Period> }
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
export function justTcgSource(product: unknown, signal?: AbortSignal, key = process.env.JUSTTCG_API_KEY): SoldSource | null {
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
    return { async summarize(value) {
        const rows = await pending;
        if (signal?.aborted) return null;
        const matching = rows.filter(row => row.language === "English" && printing(row.printing) === printing(value.printing.variant));
        const market = (variants: Variant[]) => {
            if (variants.length !== 1) return null;
            const markets = variants[0]!.markets.filter(m => (m.region === "US" || m.region === "NA") && m.currency === "USD");
            return markets.length === 1 ? markets[0]! : null;
        };
        const target = value.target;
        if (target.kind === "graded") {
            const m = market(matching.filter(row => row.type === "graded" && row.grading?.company === target.grader
                && row.grading.grade === Number(target.grade) && !row.grading.grade_label && !row.grading.qualifier && !target.qualifier));
            if (!m || m.price_status !== "current" || !Number.isFinite(m.price) || m.price <= 0) return null;
            const period = m.periods?.["90d"];
            return { source: "justtcg", estimated: true, salesUsed: 0, windowDays: 90, cents: Math.round(m.price * 100),
                periods: [{ days: 90, sales: count(period), changePct: change(period?.change_pct) }] };
        }
        const mix = target.condition === "any" ? value.mix : { [target.condition]: 1 };
        const selected = CONDITION_ORDER.flatMap(condition => {
            if (target.condition !== "any" && target.condition !== condition) return [];
            const m = market(matching.filter(row => row.type === "raw" && row.condition === targetLabel({ kind: "raw", condition })));
            return m ? [{ condition, m }] : [];
        });
        if (!selected.length) return null;
        const current = selected.filter(({ m }) => m.price_status === "current" && Number.isFinite(m.price) && m.price > 0);
        const price = mixedPrice(current.map(({ condition, m }) => ({ condition, price: m.price })), mix);
        const previous = (days: number) => mixedPrice(current.flatMap(({ condition, m }) => {
            const pct = change(days === 1 ? m.change_24h_pct : m.periods?.[days + "d"]?.change_pct);
            return pct === null || pct <= -100 ? [] : [{ condition, price: m.price / (1 + pct / 100) }];
        }), mix);
        const before = previous(1);
        const periods = [7, 30].map(days => {
            const counts = selected.map(({ m }) => count(m.periods?.[days + "d"]));
            const old = previous(days);
            return { days, sales: counts.every(n => n !== null) ? counts.reduce((a, b) => a + b, 0) : null,
                changePct: old && price !== null ? (price / old - 1) * 100 : null };
        });
        if (price === null && !periods.some(p => p.sales !== null)) return null;
        if (price !== null && before && periods.every(p => p.changePct === null))
            periods.unshift({ days: 1, sales: null, changePct: (price / before - 1) * 100 });
        return { source: "justtcg", estimated: true, salesUsed: 0, windowDays: 0, cents: price === null ? null : Math.round(price * 100),
            periods, change24hCents: before === null || price === null ? null : Math.round((price - before) * 100) };
    }};
}

function count(period?: Period) {
    const n = period?.sales_count;
    return typeof n === "number" && Number.isSafeInteger(n) && n >= 0 ? n : null;
}
function change(n?: number | null) {
    return typeof n === "number" && Number.isFinite(n) ? n : null;
}
