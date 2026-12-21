// Reads every English Pokémon card at $20 and up from JustTCG v2, one page of
// 100 at a time, following the cursor. The daily job is the only caller; the
// Movers page never reaches JustTCG.

export interface JustTcgPeriod { change_pct?: number | null; sales_count?: number | null; avg?: number | null; min?: number | null; max?: number | null }
export interface JustTcgMarket {
    price?: number | null;
    change_24h_pct?: number | null;
    periods?: Partial<Record<"7d" | "30d", JustTcgPeriod | null>> | null;
}
export interface JustTcgVariant {
    condition?: string | null;
    type?: string | null;
    printing?: string | null;
    language?: string | null;
    grading?: unknown;
    markets?: JustTcgMarket[] | null;
}
export interface JustTcgCard {
    id?: string;
    name?: string | null;
    number?: string | null;
    set?: { id?: string; name?: string | null } | null;
    external_ids?: { tcgplayer?: string | number | null } | null;
    variants?: JustTcgVariant[] | null;
}
interface Page {
    data?: JustTcgCard[];
    meta?: { has_more?: boolean; cursor?: { next?: string | null } | null } | null;
}

export type ScanStop = "done" | "cap" | "rate-limit" | "quota" | "error";
export interface ScanResult {
    cards: JustTcgCard[];
    requestsUsed: number;
    /** True only when the cursor reached the last page. Partial scans are never ranked. */
    complete: boolean;
    stop: ScanStop;
}
export interface ScanOptions {
    key: string | undefined;
    fetch?: typeof fetch;
    /** Hard cap on requests in one run. */
    maxRequests?: number;
    /** Minimum gap between requests; 1,250 ms keeps the scan at 48 a minute. */
    spacingMs?: number;
    /** Stop when the daily quota left drops below this. */
    reserve?: number;
    sleep?: (ms: number) => Promise<void>;
    signal?: AbortSignal;
}

export const SCAN_URL = "https://api.justtcg.com/v2/cards";
const QUERY = "game=pokemon&min_price=20&limit=100&language=English&include=periods.7d,periods.30d";

/** Requests per scan: MOVERS_MAX_REQUESTS, never above 120 (a full scan needs about 84). */
export const MAX_REQUESTS = 120;
export function maxRequestsFromEnv(value = process.env.MOVERS_MAX_REQUESTS): number {
    const parsed = Number(value);
    return Number.isInteger(parsed) && parsed > 0 ? Math.min(parsed, MAX_REQUESTS) : MAX_REQUESTS;
}

const wait = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms));

export async function scanJustTcg(options: ScanOptions): Promise<ScanResult> {
    const { key, signal } = options;
    if (!key) throw new Error("MOVERS_JUSTTCG_API_KEY or JUSTTCG_API_KEY is not set.");
    const get = options.fetch ?? fetch;
    const cap = Math.min(options.maxRequests ?? maxRequestsFromEnv(), MAX_REQUESTS);
    const spacing = options.spacingMs ?? 1250;
    const reserve = options.reserve ?? 50;
    const sleep = options.sleep ?? wait;
    const cards: JustTcgCard[] = [];
    let cursor: string | null = null;
    let requestsUsed = 0;
    const result = (stop: ScanStop): ScanResult => ({ cards, requestsUsed, complete: stop === "done", stop });

    for (;;) {
        if (requestsUsed >= cap) return result("cap");
        signal?.throwIfAborted();
        if (requestsUsed > 0) await sleep(spacing);
        const url = SCAN_URL + "?" + QUERY + (cursor ? "&cursor=" + encodeURIComponent(cursor) : "");
        requestsUsed++;
        let response: Response;
        try {
            response = await get(url, {
                headers: { "x-api-key": key, accept: "application/json" }, redirect: "error",
                signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(20_000)]) : AbortSignal.timeout(20_000),
            });
        } catch (error) {
            if (signal?.aborted) throw error;
            return result("error");
        }
        if (response.status === 429) return result("rate-limit");
        if (!response.ok) return result("error");
        let page: Page;
        try { page = await response.json() as Page; }
        catch { return result("error"); }
        if (!Array.isArray(page.data)) return result("error");
        cards.push(...page.data);
        const next = page.meta?.cursor?.next ?? null;
        if (page.meta?.has_more !== true || !next) return result("done");
        cursor = next;
        // The quota check comes after the page is kept: a low quota still ends the run early.
        const remaining = Number(response.headers.get("ratelimit-remaining"));
        if (response.headers.has("ratelimit-remaining") && Number.isFinite(remaining) && remaining < reserve) return result("quota");
    }
}
