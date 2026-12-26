import { fetchJson } from "../lib/http.ts";
import { getApplicationToken } from "./app-token.ts";
export { getApplicationToken, EbayAuthenticationError } from "./app-token.ts";
import { browsePressure } from "../lib/provider-usage.ts";
import { EbayBudgetError, paceCurrentBrowse } from "./daily-budget.ts";
import { browseBucketUnreported, refreshBrowseUsage, reserveBrowseRequest } from "./usage.ts";
import { requireBrowseSearchId, reserveSearchBrowseRequest } from "./search-budget.ts";
import { requireLiveEbay } from "../lib/saved-provider-evidence.ts";
import { assertEbayApiAllowed } from "../lib/dev-replay.ts";
import { getProviderContext } from "../lib/provider-context.ts";
import { activeSellerPrivacy } from "./seller-privacy.ts";
import { configuredShippingZip } from "./shipping-destination.ts";
export { configuredShippingZip } from "./shipping-destination.ts";

const EBAY_API = "https://api.ebay.com";

export const rateLimitMessage = "eBay is limiting listing checks. Completed photo reviews are saved. Continue analysis later to compare current offers.";
export const ebayRateLimited = (error: unknown) => error instanceof EbayError && error.status === 429;

export class EbayError extends Error {
    constructor(
        message: string,
        readonly status: number
    ) {
        super(message);
    }
}

/** The listing is gone, as opposed to a read that failed and may work next time. */
export function listingEnded(error: unknown): boolean {
    for (let current = error, depth = 0; current instanceof Error && depth < 10; current = current.cause, depth++)
        if (current instanceof EbayError) return current.status === 404 || current.status === 410;
    return false;
}

export type BrowseStage = "quota" | "request" | "privacy";
export async function ebayGet<T>(path: string, { signal, recoveryId, onStage }: {
    signal?: AbortSignal; keepReserve?: boolean; recoveryId?: string; onStage?: (stage: BrowseStage) => void;
} = {}): Promise<T> {
    signal?.throwIfAborted();
    assertEbayApiAllowed();
    await requireLiveEbay();
    signal?.throwIfAborted();
    const browse = path.startsWith("/buy/browse/");
    if (browse) requireBrowseSearchId();
    const { assertSqlStorageReady } = await import("../storage/index.ts");
    await assertSqlStorageReady();
    signal?.throwIfAborted();
    const token = await getApplicationToken("production");
    signal?.throwIfAborted();
    const headers: Record<string, string> = {
        Authorization: `Bearer ${token}`,
        "X-EBAY-C-MARKETPLACE-ID": "EBAY_US",
    };

    // Optional: lets eBay quote CALCULATED shipping to your ZIP.
    const zip = configuredShippingZip();
    if (zip) headers["X-EBAY-C-ENDUSERCTX"] = `contextualLocation=${encodeURIComponent(`country=US,zip=${zip.slice(0, 5)}`)}`;

    if (browse) {
        onStage?.("quota");
        const bucket = /^\/buy\/browse\/v1\/item\/?\?/.test(path) ? "buy.browse.item.bulk" : "buy.browse";
        // Analytics must run before pacing, outside the search and quota leases.
        await refreshBrowseUsage(bucket);
        signal?.throwIfAborted();
        if (bucket === "buy.browse.item.bulk" && browseBucketUnreported(bucket)) throw new EbayBudgetError(
            "eBay did not report a getItems allowance for this keyset. No request was sent.");
        // Bounded user-initiated card searches should not spread one search
        // across the remaining day. Automation retains shared soft pacing.
        // Admission/accounting below is mandatory for both paths.
        if (getProviderContext().browseMode !== "interactive-card-search") {
            const pressure = await browsePressure();
            if (pressure) await paceCurrentBrowse(pressure, signal);
        }
        await reserveSearchBrowseRequest(() => reserveBrowseRequest(signal, bucket), signal, recoveryId);
    }
    signal?.throwIfAborted();
    onStage?.("request");
    const { response, body: data } = await fetchJson(`${EBAY_API}${path}`, { headers, signal }, { service: "eBay" });

    if (!response.ok) {
        throw new EbayError(
            `eBay request failed (${response.status}): ${data.errors?.[0]?.message ?? "unknown error"}`,
            response.status
        );
    }

    if (browse) {
        onStage?.("privacy");
        await activeSellerPrivacy.redactLive(data);
    }
    return data as T;
}
