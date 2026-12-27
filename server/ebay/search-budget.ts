import { requireSpendingLeaseAsync } from "../lib/spending-lease.ts";
import { readDataFile } from "../storage/data-file.ts";
import path from "node:path";
import { createHash } from "node:crypto";
import type { EbaySearchAllowance } from "../../shared/types.ts";
import { createKeyedLock } from "../lib/keyed-lock.ts";
import { DATA_DIR } from "../lib/paths.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { withFileLease } from "../lib/file-lease.ts";
import { getBudgetContext, getProviderContext } from "../lib/provider-context.ts";
import { dailyAccountKey, EbayBudgetError, ebayBudgetFailure } from "./daily-budget.ts";

const VALID_ID = /^[a-zA-Z0-9_-]{1,80}$/;
/** One search's eBay call count. Older records (versions 1 and 2) keep their count and are
 * rewritten as version 3 on their next call; their former limits no longer apply. */
type Ledger = { version: 3; searchId: string; used: number; recoveries?: string[] };
export class EbaySearchBudgetError extends EbayBudgetError {}
/** Hard limit on eBay Browse calls for one search, its follow-up work included (December 19
 * decision). A raw search needs about 3 result pages plus finalist re-reads. Nothing exceeds
 * it: the call that would be the 31st is refused before it is sent. */
export const EBAY_SEARCH_CALL_CAP = 30;
/** Delivery lookups one search may spend on copies that eBay returned without a delivery cost. */
export const DELIVERY_LOOKUP_CAP = 20;
/** Calls kept for final checks and replacements. Scyther 10/64, December 27: these ran out and four picks were shown, but the first pick
 * had come from the very last lookup. So finding the best copy goes before filling the fifth place. */
const FINAL_CALLS = 6;
/** A delivery lookup refused before it was sent, because the search has no eBay calls left for one. It says nothing about the listing. */
export class NoLookupsLeftError extends EbaySearchBudgetError {
    constructor() { super("Optional shipping lookup unavailable.", "QUOTA"); }
}
/** This search already asked eBay about this listing. The others can still be asked. */
export class AlreadyLookedUpError extends EbaySearchBudgetError {
    constructor() { super("This listing was already looked up.", "QUOTA"); }
}
export class EbaySearchCapError extends EbaySearchBudgetError {
    constructor() {
        super(`This search reached its limit of ${EBAY_SEARCH_CALL_CAP} eBay calls. It finished with the listings it already has.`, "QUOTA");
    }
}
/** True when this error (or its cause) is the search's 30-call cap: the search stops
 * reading eBay and finishes with the listings it has, instead of failing. */
export const searchCapReached = (error: unknown) => ebayBudgetFailure(error) instanceof EbaySearchCapError;

export function requireBrowseSearchId(searchId = getBudgetContext().searchId): string {
    if (!searchId || !VALID_ID.test(searchId)) throw new EbaySearchBudgetError(
        "A valid search ID is required before eBay Browse requests can start. Follow-up work keeps the original search's request history.");
    return searchId;
}

// Count requests under their original search across restarts and continuations.
// The search's hard cap and the app's daily reserve both control admission.
export function createSearchBrowseBudget({ directory }: { directory: string }) {
    const serial = createKeyedLock();
    const fileFor = (id: string) => path.join(directory, `${createHash("sha256").update(id).digest("hex")}.json`);
    const read = async (id: string): Promise<Ledger> => {
        let value: unknown;
        try { value = JSON.parse(await readDataFile(fileFor(id), "utf8")); }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return { version: 3, searchId: id, used: 0 };
            throw new EbaySearchBudgetError("The eBay per-search request accounting could not be read. No Browse request was sent.");
        }
        const ledger = value as { version?: unknown; searchId?: unknown; used?: unknown; recoveries?: unknown } | null;
        if (!ledger || ![1, 2, 3].includes(ledger.version as number) || ledger.searchId !== id || !Number.isSafeInteger(ledger.used) || (ledger.used as number) < 0) {
            throw new EbaySearchBudgetError("The eBay per-search request accounting is invalid. No Browse request was sent.");
        }
        const attempts = ledger.recoveries;
        if (attempts !== undefined && (!Array.isArray(attempts) || attempts.length > Math.min(DELIVERY_LOOKUP_CAP, Number(ledger.used)) ||
            attempts.some(key => typeof key !== "string" || !/^[a-f0-9]{64}$/.test(key))))
            throw new EbaySearchBudgetError("Invalid quote accounting. No request was sent.");
        return { version: 3, searchId: id, used: ledger.used as number, ...(Array.isArray(attempts) && { recoveries: attempts as string[] }) };
    };
    return {
        async status(searchId?: string): Promise<EbaySearchAllowance | null> {
            if (searchId === undefined) return null;
            const id = requireBrowseSearchId(searchId), ledger = await read(id);
            return { searchId: id, limit: EBAY_SEARCH_CALL_CAP, remaining: Math.max(0, EBAY_SEARCH_CALL_CAP - ledger.used), used: ledger.used };
        },
        reserve(searchId: string | undefined, reserveDaily: () => Promise<void>, signal?: AbortSignal, { capped = true, recoveryId, rawVerification, heldCalls = 0 }: { rawVerification?: boolean; heldCalls?: number; capped?: boolean; recoveryId?: string } = {}): Promise<void> {
            const id = requireBrowseSearchId(searchId);
            return serial(id, async () => {
                await requireSpendingLeaseAsync();
                signal?.throwIfAborted();
                try {
                    await withFileLease(fileFor(id), async () => {
                        const ledger = await read(id);
                        signal?.throwIfAborted();
                        // The hard cap is checked under the search's lease, so parallel workers,
                        // retries and other processes can never push one search past it.
                        if (capped && ledger.used >= EBAY_SEARCH_CALL_CAP - heldCalls) throw new EbaySearchCapError();
                        if (rawVerification && ledger.used >= EBAY_SEARCH_CALL_CAP - 10)
                            throw new EbaySearchBudgetError("Remaining calls reserved for final price checks.", "QUOTA");
                        if (recoveryId !== undefined) {
                            const key = createHash("sha256").update(recoveryId).digest("hex");
                            const attempts = ledger.recoveries ?? [];
                            if (attempts.includes(key)) throw new AlreadyLookedUpError();
                            if (!capped || attempts.length >= DELIVERY_LOOKUP_CAP || ledger.used >= EBAY_SEARCH_CALL_CAP - FINAL_CALLS)
                                throw new NoLookupsLeftError();
                            ledger.recoveries = [...attempts, key];
                        }
                        await reserveDaily();
                        // Persist before dispatch. Failed/uncertain requests are
                        // never refunded: eBay may already have counted them.
                        await writeJsonAtomic(fileFor(id), { ...ledger, used: ledger.used + 1 } satisfies Ledger);
                    }, { signal, timeoutError: () => new EbaySearchBudgetError(
                        "The eBay per-search request accounting is locked. No Browse request was sent. Stop all app instances and inspect a retained lock after a crash; keep its budget ledger.") });
                } catch (error) {
                    signal?.throwIfAborted();
                    if (error instanceof EbayBudgetError) throw error;
                    throw new EbaySearchBudgetError("The eBay per-search request accounting could not be saved. No Browse request was sent.");
                }
            });
        },
    };
}

const budgets = new Map<string, ReturnType<typeof createSearchBrowseBudget>>();
function currentBudget() {
    const account = dailyAccountKey();
    let budget = budgets.get(account);
    if (!budget) {
        budget = createSearchBrowseBudget({ directory: path.join(DATA_DIR, "ebay-search-budgets", account) });
        budgets.set(account, budget);
    }
    return budget;
}
export function browseSearchAllowance() { return currentBudget().status(getBudgetContext().searchId); }
/** Every eBay Browse call of a search counts toward its 30-call cap, admins included. An
 * auction's price check is not a search: it is counted under the auction, uncapped, and
 * still stops at the app's daily reserve. */
export function reserveSearchBrowseRequest(reserveDaily: () => Promise<void>, signal?: AbortSignal, recoveryId?: string) {
    return currentBudget().reserve(getBudgetContext().searchId, reserveDaily, signal, { recoveryId, rawVerification: getProviderContext().rawVerification, heldCalls: getProviderContext().heldCalls, capped: getProviderContext().auctionCheck !== true });
}
