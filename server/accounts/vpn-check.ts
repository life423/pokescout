import { networkOf } from "./balance.ts";

// Free searches skip VPN, proxy and hosting-provider connections, which make
// extra accounts cheap. Those visitors can still sign in and use paid searches.
// Without PROXYCHECK_API_KEY, or if the lookup fails, nobody is held back.
const CACHE_MS = 24 * 60 * 60_000;

export function createVpnCheck({ key = () => process.env.PROXYCHECK_API_KEY?.trim() || null, request = fetch, now = Date.now }: {
    key?: () => string | null; request?: typeof fetch; now?: () => number } = {}) {
    const cache = new Map<string, { flagged: boolean; until: number }>();
    return async function flagged(ip: string | null | undefined): Promise<boolean> {
        const secret = key(), network = networkOf(ip);
        if (!secret || !network || !ip) return false;
        const address = ip.startsWith("::ffff:") ? ip.slice(7) : ip;
        const saved = cache.get(address);
        if (saved && saved.until > now()) return saved.flagged;
        try {
            const response = await request(`https://proxycheck.io/v3/${encodeURIComponent(address)}?key=${encodeURIComponent(secret)}&tag=0`, { signal: AbortSignal.timeout(3_000) });
            if (!response.ok) return false;
            const body = await response.json() as Record<string, unknown>;
            const result = body[address] as { detections?: Record<string, unknown>; network?: { type?: unknown } } | undefined;
            const detections = result?.detections ?? {};
            const isFlagged = detections.proxy === true || detections.vpn === true || detections.anonymous === true || result?.network?.type === "Hosting";
            if (cache.size > 10_000) cache.clear();
            cache.set(address, { flagged: isFlagged, until: now() + CACHE_MS });
            return isFlagged;
        } catch { return false; }
    };
}
