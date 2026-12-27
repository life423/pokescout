import { requireRecentSpendingLease, requireSpendingLease, requireSpendingLeaseAsync } from "./spending-lease.ts";
import { AsyncLocalStorage } from "node:async_hooks";

type Provider = "EBAY" | "PKMNPRICES" | "POKEMON_PRICE_TRACKER" | "OPENAI" | "TCGDEX" | "SILPHCO" | "POKEPRICE" | "PRICECHARTING" | "PSA";
/** Returning true lets that provider be called live. */
type OnMissing = (provider: Provider) => boolean | void;
const savedOnly = new AsyncLocalStorage<OnMissing>();

export function withSavedProviderEvidence<T>(onMissing: OnMissing, work: () => T): T {
    return savedOnly.run(onMissing, work);
}

// Benchmarks may reuse cached evidence. Block a cache miss before reserving
// quota or creating a spending hold; the transport guard is a second barrier.
export function requireLiveProvider(provider: Provider): void {
    if (provider === "EBAY" || provider === "OPENAI" || provider === "PKMNPRICES") requireSpendingLease();
    checkReplay(provider);
}

export async function requireLiveAi(): Promise<void> {
    await requireSpendingLeaseAsync();
    checkReplay("OPENAI");
}

// Every eBay API call needs fresh proof of ownership.
// Waiting on the SMB lock must leave other reviews and the HTTP server runnable.
export async function requireLiveEbay(): Promise<void> {
    await requireSpendingLeaseAsync();
    checkReplay("EBAY");
}

/** Photos are free and count against no eBay allowance, so a recent proof is enough. */
export async function requireLivePhotos(): Promise<void> {
    await requireRecentSpendingLease();
    checkReplay("EBAY");
}

function checkReplay(provider: Provider) {
    const onMissing = savedOnly.getStore();
    if (!onMissing) return;
    if (onMissing(provider) === true) return;
    throw new Error(`Saved evidence is missing for ${provider}. No provider request was authorized.`);
}
