import type { PhotoGradeResult, PhotoGradeAllowance, PhotoGradeCorrection } from "../../shared/photo-grade.ts";
export type { PhotoGradeResult, PhotoGradeAllowance, PhotoGradeCorrection };
import type { SniperJob, SniperMode, SniperQuote } from "../../shared/sniper.ts";
import type { BuyerAccount, BuyerEnvironment } from "../../shared/ebay-connection.ts";
export interface AccountState {
    isAdmin?: boolean; signInRequired: boolean; available: boolean;
    account: { email: string; name: string | null } | null;
    searches: { freeToday: boolean; paid: number; nextFreeAt: string; unlimited: boolean } | null;
}
export function fetchAccount(signal?: AbortSignal): Promise<AccountState> {
    return request("/api/account", { signal, cache: "no-store" });
}
export function startGoogleSignIn(): Promise<{ authorizationUrl: string }> {
    return request("/api/account/google/start", { method: "POST" });
}
export function signOut(): Promise<AccountState> {
    return request("/api/account/sign-out", { method: "POST" });
}

export function fetchShippingDestination(signal?: AbortSignal) {
    return request<{ zip: string | null }>("/api/shipping-destination", { signal, cache: "no-store" });
}
export function saveShippingDestination(zip: string) {
    return request<{ zip: string }>("/api/shipping-destination", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ zip }) });
}

export function fetchAuctionJobs(signal?: AbortSignal, includeSandbox = false): Promise<{ jobs: SniperJob[] }> {
    return request(includeSandbox ? "/api/sniper" : "/api/sniper?mode=reminder", { signal });
}
export function fetchBuyerAccount(signal?: AbortSignal, environment: BuyerEnvironment = "production"): Promise<BuyerAccount> {
    return request(`/api/ebay/connection?environment=${environment}`, { signal });
}
export function startBuyerConnection(environment: BuyerEnvironment): Promise<{ authorizationUrl: string }> {
    return request("/api/ebay/connection/start", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ environment }),
    });
}
export function disconnectBuyerAccount(environment: BuyerEnvironment = "production"): Promise<BuyerAccount> {
    return request(`/api/ebay/connection/disconnect?environment=${environment}`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ environment }),
    });
}
export function previewSnipe(url: string, mode: SniperMode, searchId?: string, signal?: AbortSignal): Promise<{ quote: SniperQuote }> {
    return request("/api/sniper/preview", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ url, mode, searchId }), signal,
    });
}
export function armSnipe(quote: SniperQuote, mode: SniperMode, maxBid: number, searchId?: string, leadSeconds?: number): Promise<{ job: SniperJob }> {
    return request("/api/sniper", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url: quote.url, mode, maxBid, leadSeconds, title: quote.title, endTime: quote.endTime, shipping: quote.shipping, buyerConnectionId: quote.buyerConnectionId, searchId }),
    });
}
export function cancelSnipe(id: string): Promise<{ job: SniperJob }> {
    return request(`/api/sniper/${encodeURIComponent(id)}`, { method: "DELETE" });
}
/** What a finished search's AI work cost, from the server's spending ledger, and how many eBay calls it used. */
export async function fetchSearchCost(searchId: string, signal?: AbortSignal): Promise<{ costUsd: number; ebayCalls: number | null }> {
    const body = await request<{ costUsd: number; ebayCalls?: number | null }>("/api/card-search/cost", {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ searchId }), signal, cache: "no-store" });
    return { costUsd: body.costUsd, ebayCalls: typeof body.ebayCalls === "number" && Number.isFinite(body.ebayCalls) ? body.ebayCalls : null };
}
export class ApiRequestError extends Error {
    constructor(message: string, readonly code?: string) { super(message); }
}

async function reach(url: string, init?: RequestInit): Promise<Response> {
    try {
        const headers = new Headers(init?.headers);
        headers.set("X-Pokemon-Flipper", "1");
        return await fetch(url, { ...init, headers });
    } catch (error) {
        if (init?.signal?.aborted) throw error;
        throw new ApiRequestError("The app connection was interrupted. Reconnect to continue.");
    }
}

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
    const response = await reach(url, init);
    const body = await response.json().catch(() => {
        init?.signal?.throwIfAborted();
        return null;
    });

    if (!response.ok) {
        throw new ApiRequestError(body?.error ?? `Request failed (${response.status})`, body?.code);
    }

    return body as T;
}

/** Grade one card from the user's own photos. Consent saves the photos and result for training. */
export function gradeCardPhotos(photos: { front: string; back?: string }, consent: boolean, signal?: AbortSignal): Promise<PhotoGradeResult> {
    return request("/api/photo-grade", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ photos, consent }), signal, cache: "no-store" });
}
export function fetchPhotoGradeAllowance(signal?: AbortSignal): Promise<PhotoGradeAllowance> {
    return request("/api/photo-grade/allowance", { signal, cache: "no-store" });
}
export function savePhotoGradeCorrection(id: string, correction: PhotoGradeCorrection): Promise<{ saved: true }> {
    return request(`/api/photo-grade/${encodeURIComponent(id)}/correction`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(correction) });
}
export function withdrawPhotoGradeTraining(id: string): Promise<{ withdrawn: boolean }> {
    return request(`/api/photo-grade/${encodeURIComponent(id)}/training`, { method: "DELETE" });
}
