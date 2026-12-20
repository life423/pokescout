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

interface Variant { printing: string; condition: string; price: number; priceStatus?: string; priceChange24hr: number | null }
interface Product { tcgplayerId: string; variants: Variant[] }
const cache = new Map<string, { until: number; rows: Promise<Variant[]> }>();

async function load(id: string, key: string): Promise<Variant[]> {
    const response = await fetch("https://api.justtcg.com/v1/cards?tcgplayerId=" + id + "&include_price_history=false", {
        headers: { "x-api-key": key }, redirect: "error", signal: AbortSignal.timeout(2500)
    });
    if (!response.ok) return [];
    const { data } = await response.json() as { data: Product[] };
    return data.length === 1 && String(data[0]?.tcgplayerId) === id ? data[0]!.variants : [];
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
        if (value.target.kind !== "raw" || signal?.aborted) return null;
        // Give a slow provider only a short grace period once PKMNPrices is ready.
        let timer: ReturnType<typeof setTimeout> | undefined;
        const rows = await Promise.race([pending, new Promise<Variant[]>(resolve => {
            timer = setTimeout(() => resolve([]), 350);
        })]).finally(() => clearTimeout(timer));
        const mix = value.target.condition === "any" ? value.mix : { [value.target.condition]: 1 };
        const current = [], previous = [];
        for (const condition of CONDITION_ORDER) {
            const matches = rows.filter(row => printing(row.printing) === printing(value.printing.variant)
                && row.condition === targetLabel({ kind: "raw", condition }));
            const row = matches[0];
            if (matches.length !== 1 || !row || (row.priceStatus && row.priceStatus !== "current")
                || !Number.isFinite(row.price) || row.price <= 0) continue;
            current.push({ condition, price: row.price });
            const pct = row.priceChange24hr;
            if (pct !== null && Number.isFinite(pct) && pct > -100)
                previous.push({ condition, price: row.price / (1 + pct / 100) });
        }
        const price = mixedPrice(current, mix), before = mixedPrice(previous, mix);
        if (price === null) return null;
        return { source: "justtcg", estimated: true, salesUsed: 0, windowDays: 0, cents: Math.round(price * 100),
            change24hCents: before === null ? null : Math.round((price - before) * 100) };
    }};
}
