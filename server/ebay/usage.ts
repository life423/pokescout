import { ebayGet } from "./api.ts";
import type { EbayUsage } from "../../shared/types.ts";
import { createSingleFlight } from "../lib/single-flight.ts";
import { dailyAccountKey, dailyBrowseReserve, reserveDailyBrowseCall, type BrowseBucket } from "./daily-budget.ts";
import { browseSearchAllowance } from "./search-budget.ts";
import { recordProviderUsage } from "../lib/provider-usage.ts";
export { EbayBudgetError, ebayBudgetFailure } from "./daily-budget.ts";

const share = createSingleFlight();
const MAX_AGE_MS = 60_000;
const standard = "buy.browse", bulk = "buy.browse.item.bulk";
interface Rate {
    count: number; limit: number; remaining: number; reset?: string; timeWindow?: number;
}
interface RateLimits {
    rateLimits?: {
        apiName: string;
        resources?: { name: string; rates?: Rate[] }[];
    }[];
}

const saved = new Map<string, { usage: EbayUsage; at: number }>();
const retryAfter = new Map<string, number>();
// Buckets Analytics answered for but did not list. A keyset without getItems
// may omit buy.browse.item.bulk; its detail reads then go one listing at a time.
const unreported = new Set<string>();
export function browseBucketUnreported(bucket: BrowseBucket): boolean {
    return unreported.has(dailyAccountKey() + bucket);
}
function current(key: string) {
    const entry = saved.get(key);
    return entry && Date.parse(entry.usage.resetsAt ?? "") > Date.now() ? entry : null;
}

async function observeQuota(usage: EbayUsage) {
    const account = process.env.EBAY_CLIENT_ID?.trim();
    if (!account || !usage.resetsAt) return;
    await recordProviderUsage("EBAY", account, { limit: usage.limit, remaining: usage.remaining,
        observedAt: new Date().toISOString(), resetsAt: usage.resetsAt }).catch(() => {});
}

// Refresh both resources with one Analytics request, even when the first work
// after startup is an interactive detail lookup. Never poll inside a file lease.
export async function refreshBrowseUsage(bucket: BrowseBucket, fresh = false): Promise<EbayUsage | null> {
    const account = dailyAccountKey(), key = account + bucket;
    const prior = current(key);
    if (!fresh && prior && Date.now() - prior.at < MAX_AGE_MS) return prior.usage;
    if (!fresh && Date.now() < (retryAfter.get(key) ?? 0)) return prior?.usage ?? null;

    const rates = await share(account, async () => {
        const results = new Map<BrowseBucket, EbayUsage>();
        let data: RateLimits;
        try {
            data = await ebayGet<RateLimits>("/developer/analytics/v1_beta/rate_limit/?api_name=Browse&api_context=buy");
        } catch {
            for (const name of [standard, bulk]) retryAfter.set(account + name, Date.now() + 5000);
            return results;
        }
        if (account !== dailyAccountKey()) throw new Error("eBay credentials changed during quota refresh.");
        const resources = data.rateLimits?.find(api => api.apiName === "Browse")?.resources;
        for (const name of [standard, bulk] as const) {
            const windows = resources?.find(resource => resource.name === name)?.rates;
            if (windows?.length) unreported.delete(account + name); else unreported.add(account + name);
            const rate = windows?.find(r => r.timeWindow === 86400) ??
                (windows?.length === 1 && windows[0].timeWindow === undefined ? windows[0] : undefined);
            if (!rate || !rate.reset || !Number.isFinite(Date.parse(rate.reset))) {
                retryAfter.set(account + name, Date.now() + 5000);
                continue;
            }
            retryAfter.delete(account + name);
            const usage = { used: rate.count, limit: rate.limit, remaining: rate.remaining,
                resetsAt: rate.reset, braking: rate.remaining <= dailyBrowseReserve(rate.limit) };
            if (Date.parse(rate.reset) <= Date.now()) {
                retryAfter.set(account + name, Date.now() + 5000);
                // An expired report can be displayed as history, never applied as a refill.
                results.set(name, usage);
                continue;
            }
            const reconciled = await reserveDailyBrowseCall(usage, { consume: false, bucket: name });
            saved.set(account + name, { usage: reconciled, at: Date.now() });
            results.set(name, reconciled);
            if (name === standard) await observeQuota(reconciled);
        }
        return results;
    });
    return rates.get(bucket) ?? current(key)?.usage ?? null;
}

export async function ebayUsage({ fresh = false, cachedOnly = false }: { fresh?: boolean; cachedOnly?: boolean } = {}): Promise<EbayUsage | null> {
    const cached = current(dailyAccountKey() + standard);
    const usage = cachedOnly ? cached && Date.now() - cached.at < MAX_AGE_MS ? cached.usage : null
        : await refreshBrowseUsage(standard, fresh);
    const searchBudget = await browseSearchAllowance();
    return usage && searchBudget ? { ...usage, searchBudget } : usage;
}

// The file is authoritative under its lease. A second process may have
// reconciled a new limit or reset since this process last read Analytics.
export async function reserveBrowseRequest(signal: AbortSignal | undefined, bucket: BrowseBucket) {
    const key = dailyAccountKey() + bucket;
    const usage = await reserveDailyBrowseCall(null, { signal, bucket });
    saved.set(key, { usage, at: saved.get(key)?.at ?? 0 });
    if (bucket === standard) await observeQuota(usage);
}
