import { digest, observe, recordCharge } from "../db/observations.ts";
import { requireSpendingLeaseAsync } from "../lib/spending-lease.ts";
import { centralDay } from "../accounts/balance.ts";
import { allocateDaily, releaseDaily, spentDaily, type Allocate, type Release, type SpentDaily } from "../db/ai-budget.ts";
import { dailyPool } from "./daily-pool.ts";
import { aiLimitsOff, dailyAiLimit } from "../accounts/provider-budget.ts";
import { withFileLease } from "../lib/file-lease.ts";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { DATA_DIR } from "../lib/paths.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { createLimiter } from "../lib/concurrency.ts";
import { sqlDocument } from "../storage/documents.ts";
import { readDataFile } from "../storage/data-file.ts";
import type { AiUsageContext } from "./usage-context.ts";

// One spending guard: a pause switch and an optional per-search dollar cap,
// kept in ai-spending.json. Before each paid AI request a cautious estimate
// is held against the cap; afterwards the cost OpenAI reports replaces it.

const AI_GUARD_CODES = ["AI_PAUSED", "AI_BUDGET", "AI_EVIDENCE_HELD", "AI_ACCOUNTING", "AI_INPUT_PREFLIGHT"] as const;
type AiGuardCode = typeof AI_GUARD_CODES[number];
export class AiSpendingError extends Error {
    readonly scope?: "search" | "listing";
    constructor(readonly code: AiGuardCode, message: string, options?: ErrorOptions & { scope?: "search" | "listing" }) {
        super(message, options);
        this.scope = options?.scope;
    }
}
export class AiSearchAllowanceError extends AiSpendingError {
    constructor(message: string) { super("AI_BUDGET", message); }
}
/** A local search limit still permits comparing completed reviews. A provider
 * or account-wide stop must halt the whole workflow instead. */
export class SearchCostLimitError extends AiSearchAllowanceError {
    constructor(message = "This search has reached its review budget.") { super(message); }
}

// Preparation and the resulting listing search share one ledger entry.
// All ceilings are cumulative, including outstanding reservations.
export type SearchSpendStage = "prepare" | "review" | "verify" | "best-deal" | "compare" | "chat" | "grade" | "mint" | "value" | "titles";
export const STAGE_CEILINGS = {
    prepare: 0.01,
    review: 0.20,
    verify: 0.23,
    // All the photos of the copy about to be shown as the best deal: up to this, or a Find search's own dollar less the same margin.
    "best-deal": 0.235,
    compare: 0.25,
    chat: 0.25,
    // One in-person photo grade (its own ledger entry): 2 to 3 cents in practice, but up to about 15 is set aside first.
    grade: 0.20,
    // The closer look at a card that could be mint, all its calls together: about 5 cents in practice, but its last one
    // reads up to two dozen photos and sets aside up to 30 cents first.
    mint: 0.75,
    // Check value's one photo read of a card: a few hundredths of a cent in practice.
    value: 0.02,
    // Check value's reads of sold-listing titles a lookup: about two thousandths of a cent a title, each read once ever.
    titles: 0.05,
};
export function aiSpendingFailure(error: unknown): AiSpendingError | null {
    const seen = new Set<unknown>();
    for (let current = error; current && typeof current === "object" && !seen.has(current);) {
        seen.add(current);
        const value = current as { code?: unknown; message?: unknown; cause?: unknown; scope?: unknown };
        const code = AI_GUARD_CODES.find(code => code === value.code);
        if (code) return current instanceof AiSpendingError ? current
            : new AiSpendingError(code, typeof value.message === "string" ? value.message : "The local AI guard stopped this request.",
                { scope: value.scope === "listing" || value.scope === "search" ? value.scope : undefined });
        current = value.cause;
    }
    return null;
}

/** A configured limit can further restrict the built-in search allowances. */
export const AI_SEARCH_HARD_CAP_USD = 5;
/** Raw work and graded Find searches, including administrators', stop at this amount. Only an ungraded Find search may go further. */
export const RAW_SEARCH_HARD_CAP_USD = STAGE_CEILINGS.compare;
/** Leave room for the final comparison after photo reviews stop. */
export const RAW_REVIEW_CAP_USD = STAGE_CEILINGS.review;
/** An ungraded Find search may cost up to this while its time limit is off (December 23 decision),
 * so one with hundreds of listings can check them all. The goal is still 25 cents. */
export const FIND_SEARCH_CAP_USD = 1;
/** The saved scope decides, so later chat and other processes keep the search's own limit. Photo work stops a little
 * earlier, to leave room for the final comparison. */
const rawCapFor = (account: Account | undefined, stage?: SearchSpendStage) => {
    const cap = account?.buyNow && account.rawSearch && !account.learning ? FIND_SEARCH_CAP_USD : RAW_SEARCH_HARD_CAP_USD;
    return money(stage === "review" || stage === "verify" ? cap - (RAW_SEARCH_HARD_CAP_USD - RAW_REVIEW_CAP_USD)
        : stage === "best-deal" ? cap - (RAW_SEARCH_HARD_CAP_USD - STAGE_CEILINGS["best-deal"]) : cap);
};
// USD per million tokens for the models this app calls.
const RATES: Record<string, { input: number; cached: number; write: number; output: number }> = {
    "gpt-5.4-mini": { input: 0.75, cached: 0.075, write: 0.75, output: 4.5 },
    "gpt-5.6-terra": { input: 2, cached: 0.2, write: 2.5, output: 12 },
    "gpt-5.6-luna": { input: 0.2, cached: 0.02, write: 0.25, output: 1.2 },
    "gpt-6-luna": { input: 0.1, cached: 0.01, write: 0.125, output: 0.5 },
    // Stronger models priced for photo-grading comparisons (standard tier, short context).
    "gpt-6.1-terra": { input: 1, cached: 0.05, write: 1.25, output: 5 },
    "gpt-6.2-sol": { input: 2, cached: 0.1, write: 2.5, output: 10 },
    "gpt-6.3-astra": { input: 8, cached: 0.4, write: 10, output: 40 },
};
// Reserve one text token per UTF-8 byte plus the image allowance.
const TOKENS_PER_IMAGE = 3000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

interface Control { version: 1; paused: boolean; perSearchCapUsd: number | null; pauseReason?: string }
interface Account { spentUsd: number; heldUsd: number; attempts: number; open: Record<string, number>; rawSearch?: boolean; learning?: boolean; buyNow?: boolean; find?: boolean }
interface DailyBudget { day: string; committedUsd: number }
interface Book { daily?: DailyBudget; version: 2; searches: Record<string, Account> }
export interface AiReservation { searchId: string; attemptId: string; model: string; stage?: SearchSpendStage; budgetDay?: string; bounded?: boolean }

const accounting = (message: string, cause?: unknown): never => { throw new AiSpendingError("AI_ACCOUNTING", message, { cause, scope: "search" }); };
const money = (value: number) => Math.round(value * 1e9) / 1e9;

function longContext(model: string, inputTokens: number) {
    return model !== "gpt-5.4-mini" && inputTokens > 272_000;
}

/** OpenAI processing tier for paid calls: fast (Fast mode, formerly Priority,
 * billed at twice the standard rates), standard, or flex (half price, slower,
 * standard retry when busy). Read per call so a restart is not needed in tests. */
export type AiTier = "fast" | "standard" | "flex";
export function aiTier(): AiTier {
    const tier = process.env.POKESCOUT_AI_TIER?.trim().toLowerCase();
    return tier === "standard" || tier === "flex" ? tier : "fast";
}
/** Keep the model and evidence but skip the Fast premium for raw photo
 * checks and the final comparison, which can have a large input, and for an
 * in-person grade, which took about 8 seconds on either tier.
 * An explicitly configured Flex run keeps its usual fallback behavior. */
export function requestTier(context: AiUsageContext, stage?: SearchSpendStage): AiTier {
    const tier = aiTier();
    return tier === "fast" && (stage === "grade" || stage === "mint" || context.rawSearch && (stage === "review" || stage === "verify" || stage === "best-deal" || stage === "compare")) ? "standard" : tier;
}
// "batch" is OpenAI's Batch API (overnight pre-grading): half the standard price.
const TIER_PRICE: Record<string, number> = { flex: 0.5, batch: 0.5, priority: 2, fast: 2 };

/** Worst-case cost of one request in USD, from its size. No network call. */
export function estimateRequestUsd(body: any, processing = aiTier()): number {
    const rates = typeof body?.model === "string" ? RATES[body.model] : undefined;
    if (!rates) throw new AiSpendingError("AI_INPUT_PREFLIGHT", "This AI model has no known price, so no paid request was sent.", { scope: "search" });
    const output = body.max_output_tokens;
    if (!Number.isSafeInteger(output) || output <= 0) throw new AiSpendingError("AI_INPUT_PREFLIGHT", "A paid AI request needs a maximum output.", { scope: "search" });
    let images = 0;
    const text = JSON.stringify(body, (_key, value) => {
        if (typeof value === "string" && value.startsWith("data:image/")) { images++; return ""; }
        return value;
    });
    const inputTokens = Buffer.byteLength(text, "utf8") + images * TOKENS_PER_IMAGE;
    const long = longContext(body.model, inputTokens);
    // A fast call is held at the fast price; flex may fall back to standard, so it is held at standard.
    const tier = processing === "fast" || body.service_tier === "priority" ? TIER_PRICE.fast! : 1;
    return money(tier * (inputTokens * Math.max(rates.input, rates.write) * (long ? 2 : 1) + output * rates.output * (long ? 1.5 : 1)) / 1e6);
}
/** Upper bound for a raw request. Reserve the whole published input context
 * for images because their tokenization varies by model; text-only requests
 * use a byte-per-token bound plus framing. The configured tier and the
 * highest cache-write rate apply; Flex reserves at standard rates. */
export function reserveRawRequestUsd(body: any, countedInputTokens?: number | null, processing = aiTier()): number {
    const ordinary = estimateRequestUsd(body, processing);
    let hasImage = false, unsupportedInput = false;
    const text = JSON.stringify(body, (_key, value) => {
        if (typeof value === "string" && value.startsWith("data:image/")) { hasImage = true; return ""; }
        if (value && typeof value === "object" && value.type === "input_image") hasImage = true;
        if (value && typeof value === "object" && ["input_audio", "input_video", "input_file"].includes(value.type)) unsupportedInput = true;
        return value;
    });
    if (unsupportedInput || body.tools?.length || body.prompt_cache_options?.ttl === "12h" || ![undefined, "default", "priority", "flex"].includes(body.service_tier))
        throw new AiSpendingError("AI_INPUT_PREFLIGHT", "This AI request has costs outside the raw search budget. No paid request was sent.", { scope: "search" });
    const rates = RATES[body.model]!;
    const counted = Number.isSafeInteger(countedInputTokens) && countedInputTokens! > 0 && countedInputTokens! <= 1_050_000
        ? Math.min(1_050_000, countedInputTokens! + 4096) : null;
    const input = counted ?? (hasImage ? 1_050_000 : Math.min(1_050_000, Buffer.byteLength(text, "utf8") + 4096));
    const long = longContext(body.model, input);
    const tier = body.service_tier === "priority" || processing === "fast" ? 2 : 1;
    const bound = tier * (input * Math.max(rates.input, rates.write * 2) * (long ? 2 : 1) + body.max_output_tokens * rates.output * (long ? 1.5 : 1)) / 1e6;
    return Math.max(ordinary, Math.ceil(bound * 1e9) / 1e9);
}
/** Actual cost from OpenAI's reported usage, or null when the receipt is incomplete. */
export function reportedUsd(model: string, result: any): number | null {
    const rates = RATES[model], usage = result?.usage;
    if (!rates || !Number.isSafeInteger(usage?.input_tokens) || !Number.isSafeInteger(usage?.output_tokens)) return null;
    const details = usage.input_tokens_details ?? {};
    const cached = Number.isSafeInteger(details.cached_tokens) ? details.cached_tokens : 0, writes = Number.isSafeInteger(details.cache_write_tokens) ? details.cache_write_tokens : 0;
    if (cached < 0 || writes < 0 || usage.output_tokens < 0 || cached + writes > usage.input_tokens) return null;
    // The tier OpenAI reports decides the price: flex is half, fast (reported as
    // "priority" on older models) is double, and anything else is standard.
    const tier = TIER_PRICE[result?.service_tier] ?? 1;
    const long = longContext(model, usage.input_tokens);
    const input = (usage.input_tokens - cached - writes) * rates.input + cached * rates.cached + writes * rates.write;
    return money(tier * (input * (long ? 2 : 1) + usage.output_tokens * rates.output * (long ? 1.5 : 1)) / 1e6);
}

/** For bounded searches, missing cache-write information cannot mean zero.
 * Use exact 30m/12h counts when present, otherwise book the upper input rate. */
function boundedReportedUsd(model: string, result: any): number | null {
    const rates = RATES[model], usage = result?.usage;
    if (!rates || !Number.isSafeInteger(usage?.input_tokens) || usage.input_tokens < 0 ||
        !Number.isSafeInteger(usage?.output_tokens) || usage.output_tokens < 0) return null;
    const detail = usage.input_tokens_details ?? {}, cached = detail.cached_tokens, writes = detail.cache_write_tokens;
    const breakdown = detail.cache_write_tokens_details;
    const valid = Number.isSafeInteger(cached) && cached >= 0 && Number.isSafeInteger(writes) && writes >= 0 && cached + writes <= usage.input_tokens;
    const separated = writes === 0 || Number.isSafeInteger(breakdown?.ttl_30m_tokens) && breakdown.ttl_30m_tokens >= 0 &&
        Number.isSafeInteger(breakdown?.ttl_12h_tokens) && breakdown.ttl_12h_tokens >= 0 && breakdown.ttl_30m_tokens + breakdown.ttl_12h_tokens === writes;
    const inputCost = valid && separated ? (usage.input_tokens - cached - writes) * rates.input + cached * rates.cached +
        (breakdown?.ttl_30m_tokens ?? 0) * rates.write + (breakdown?.ttl_12h_tokens ?? 0) * rates.write * 2
        : usage.input_tokens * Math.max(rates.input, rates.write * 2);
    const long = longContext(model, usage.input_tokens), tier = TIER_PRICE[result.service_tier] ?? 1;
    return money(tier * (inputCost * (long ? 2 : 1) + usage.output_tokens * rates.output * (long ? 1.5 : 1)) / 1e6);
}

/** Other requests' holds only reserve room until they settle. A request that
 * fits once they settle waits for them instead of ending the search early. */
class WaitForHolds extends Error {}
// Longer than one request can take: a 65-second Flex attempt plus a 70-second standard retry.
const HOLD_WAIT_MS = 140_000;

// Analytics only. A fallback hold and a conservative cache upper bound are
// both estimates even when they happen to equal the eventual receipt.
export function chargeBasis(model: string, result: any, bounded: boolean) {
    if (!["default", "standard", "priority", "fast", "flex", "batch"].includes(result?.service_tier)
        || reportedUsd(model, result) === null) return "estimated";
    if (!bounded) return "reported";
    const details = result.usage.input_tokens_details;
    const cached = details?.cached_tokens, writes = details?.cache_write_tokens;
    if (!Number.isSafeInteger(cached) || !Number.isSafeInteger(writes)) return "estimated";
    const breakdown = details.cache_write_tokens_details;
    if (writes !== 0 && !(Number.isSafeInteger(breakdown?.ttl_30m_tokens) && breakdown.ttl_30m_tokens >= 0 &&
        Number.isSafeInteger(breakdown?.ttl_12h_tokens) && breakdown.ttl_12h_tokens >= 0 &&
        breakdown.ttl_30m_tokens + breakdown.ttl_12h_tokens === writes)) return "estimated";
    return "reported";
}

export function createAiSpendingGuard({ directory = DATA_DIR, now = Date.now,
    allocate = process.env.NODE_TEST_CONTEXT ? undefined : allocateDaily, holdWaitMs = HOLD_WAIT_MS,
    release = allocate === allocateDaily ? releaseDaily : undefined, idleMs, spent = allocate === allocateDaily ? spentDaily : undefined,
}: { directory?: string; now?: () => number; holdWaitMs?: number; allocate?: Allocate; release?: Release; idleMs?: number; spent?: SpentDaily } = {}) {
    const pool = allocate && dailyPool(allocate, now, release, idleMs);
    const unavailable = (error: unknown) => accounting("Shared AI spending could not be verified. No paid request was sent.", error);
    const controlFile = path.join(directory, "ai-spending.json"), bookFile = path.join(directory, "ai-spending-v2.json");
    const serial = createLimiter(1);
    async function read<T>(file: string): Promise<T | null> {
        try { return JSON.parse(await readDataFile(file, "utf8")) as T; }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
            return accounting("Paid AI is paused because its spending records could not be read.", error);
        }
    }
    async function control(): Promise<Control | null> {
        const value = await read<Control>(controlFile);
        if (value === null) return null;
        if (typeof value.paused !== "boolean" || !(value.perSearchCapUsd === null || typeof value.perSearchCapUsd === "number" &&
            value.perSearchCapUsd >= 0 && value.perSearchCapUsd <= AI_SEARCH_HARD_CAP_USD)) return accounting("Paid AI is paused because its spending control is invalid.");
        return value;
    }
    const book = async (): Promise<Book> => (await read<Book>(bookFile)) ?? { version: 2, searches: {} };
    const account = (records: Book, searchId: string) => records.searches[searchId] ??= { spentUsd: 0, heldUsd: 0, attempts: 0, open: {} };

    let openingSearches: (day: string) => Promise<string[]> = async () => [];
    async function dailyBudget(records: Book): Promise<DailyBudget> {
        const day = centralDay(now());
        if (records.daily?.day === day) {
            if (!Number.isFinite(records.daily.committedUsd) || records.daily.committedUsd < 0)
                return accounting("Daily spending could not be verified.");
            return records.daily;
        }
        let committedUsd = 0;
        if (!records.daily) {
            for (const id of await openingSearches(day)) {
                const prior = records.searches[id];
                if (prior) committedUsd += prior.spentUsd + prior.heldUsd;
            }
        }
        return records.daily = { day, committedUsd: money(committedUsd) };
    }
    // Fold only work already queued while waiting for the ledger. Every operation
    // sees earlier mutations in order. No hold escapes before the atomic commit,
    // and a failed commit rejects the entire group. Never cache across leases.
    interface Edit {
        records: Book;
        authorize: () => Promise<void>;
        settings: () => Promise<Control | null>;
        dirty: boolean;
        pause: boolean;
    }
    interface Change {
        /** Books new money, so it needs proof of ownership and the current settings. */
        books: boolean;
        apply: (edit: Edit) => Promise<() => void>;
        reject: (error: unknown) => void;
    }
    let pending: Change[] | undefined;
    function updateLedger<T>(run: (edit: Edit) => Promise<T>, books = false): Promise<T> {
        return new Promise<T>((resolve, reject) => {
            const change: Change = {
                books,
                async apply(edit) {
                    try {
                        const result = await run(edit);
                        return () => resolve(result);
                    } catch (error) {
                        // Normal denials affect only their caller. Infrastructure
                        // failures must never authorize other requests in the group.
                        if (!(error instanceof WaitForHolds || error instanceof AiSpendingError && error.code !== "AI_ACCOUNTING")) throw error;
                        return () => reject(error);
                    }
                },
                reject,
            };
            if (pending && pending.length < 32 && !sqlDocument(bookFile)) { pending.push(change); return; }
            const group = pending = [change];
            const close = () => { if (pending === group) pending = undefined; };
            void serial(() => withFileLease(bookFile, async () => {
                close();
                let controlRead: Promise<Control | null> | undefined;
                // Only this sealed transaction can share its probe. Enqueue before
                // awaiting ownership so pauses retain their exact FIFO boundary.
                let ownership: Promise<void> | undefined;
                const authorize = () => ownership ??= requireSpendingLeaseAsync(), settings = () => controlRead ??= control();
                // All three are read fresh under this lease, and each is still awaited before any hold is booked.
                // Reading them side by side saves about half the trips to network storage in a row.
                if (group.some(item => item.books)) for (const read of [authorize(), settings()]) read.catch(() => {});
                const edit: Edit = { records: await book(), authorize, settings, dirty: false, pause: false };
                const notify: (() => void)[] = [];
                for (const item of group) notify.push(await item.apply(edit));
                if (edit.dirty) await writeJsonAtomic(bookFile, edit.records);
                if (edit.pause) {
                    const settings = await edit.settings();
                    if (settings) await writeJsonAtomic(controlFile, { ...settings, paused: true,
                        pauseReason: "Paid AI paused itself: a request cost well over its estimate. Check the costs before turning it back on." });
                }
                // Saved. Nobody needs to wait for the lock file to be removed, except the next group.
                // A database's save isn't final until its lock closes, so there the answers wait.
                if (sqlDocument(bookFile)) return notify;
                for (const done of notify) done();
                return [];
            }, { timeoutError: () => new AiSpendingError("AI_ACCOUNTING", "Spending records are busy. Try again shortly.") }))
                .then(notify => { for (const done of notify) done(); }, error => {
                    close();
                    for (const item of group) item.reject(error);
                });
        });
    }
    function reserveOnce(body: unknown, context: AiUsageContext, baseEstimate: number, stage: SearchSpendStage | undefined, wait: boolean,
        countedInputTokens?: number | null, signal?: AbortSignal): Promise<AiReservation | { preflightDay: string } | { stopped: unknown }> {
        return updateLedger(async edit => {
            await edit.authorize();
            if (edit.pause) throw new AiSpendingError("AI_PAUSED", "Paid AI is paused locally.");
            const settings = await edit.settings();
            if (!settings) throw new AiSpendingError("AI_PAUSED", "Paid AI is paused because its spending control is not set up.");
            if (settings.paused) throw new AiSpendingError("AI_PAUSED", settings.pauseReason ?? "Paid AI is paused locally.");
            if (!context.searchId || !UUID.test(context.searchId))
                throw new AiSpendingError("AI_INPUT_PREFLIGHT", "Paid AI needs a search ID so its cost is recorded.", { scope: "search" });
            const records = edit.records, current = account(records, context.searchId);
            const holds = current.open && typeof current.open === "object" && !Array.isArray(current.open) ? Object.values(current.open) : null;
            if (!Number.isFinite(current.spentUsd) || current.spentUsd < 0 || !Number.isFinite(current.heldUsd) || current.heldUsd < 0 ||
                !Number.isSafeInteger(current.attempts) || current.attempts < 0 || !holds || holds.some(value => !Number.isFinite(value) || value < 0) ||
                Math.abs(holds.reduce((sum, value) => sum + value, 0) - current.heldUsd) > 0.000001)
                return accounting("The search's AI spending records are invalid. No paid request was sent.");
            if (current.rawSearch !== undefined && typeof current.rawSearch !== "boolean") return accounting("The search's AI spending scope is invalid.");
            if (current.learning !== undefined && typeof current.learning !== "boolean") return accounting("Invalid learning scope.");
            if (current.buyNow !== undefined && typeof current.buyNow !== "boolean") return accounting("Invalid search scope.");
            if (context.buyNow && !current.buyNow) {
                current.buyNow = true;
                edit.dirty = true;
            }
            if (context.learning && !current.learning) {
                current.learning = true;
                edit.dirty = true;
            }
            if ((context.rawSearch || current.learning) && !current.rawSearch) {
                // Persist the classification even if the next reservation is
                // refused, so later chat or another process cannot bypass it.
                current.rawSearch = true;
                edit.dirty = true;
            }
            // Direct graded reads and Ask can run without a parent Buy Now context.
            // Keep their ceiling on restart without granting the raw Buy Now uplift.
            if (current.find !== undefined && typeof current.find !== "boolean") return accounting("Invalid Find scope.");
            if (context.find && !current.find) {
                current.find = true;
                edit.dirty = true;
            }
            const limited = !aiLimitsOff();
            const raw = current.rawSearch === true;
            // Preparation shares the later search ID before its grader is
            // known, so no caller can overspend before
            // the raw classification is saved.
            // Only a resolved standard payload can use the smaller hold.
            // Unspecified tiers retain the configured worst-case price.
            const processing = (body as { service_tier?: string }).service_tier === "default" ? requestTier(context, stage) : aiTier();
            const bounded = raw || !!current.buyNow || !!current.find || stage === "prepare";
            const estimate = bounded ? reserveRawRequestUsd(body, countedInputTokens, processing) : baseEstimate;
            const projected = money(current.spentUsd + current.heldUsd + estimate);
            const rawCap = rawCapFor(current, stage);
            // A graded Find search keeps its 25 cent limit when the stage ceilings below are off.
            if (bounded && projected > rawCap) {
                if (wait && current.heldUsd > 0 && money(current.spentUsd + estimate) <= rawCap) throw new WaitForHolds();
                throw new SearchCostLimitError();
            }
            if (limited && stage && !raw && projected > STAGE_CEILINGS[stage]) {
                if (wait && current.heldUsd > 0 && money(current.spentUsd + estimate) <= STAGE_CEILINGS[stage]) throw new WaitForHolds();
                throw new SearchCostLimitError();
            }
            if ((limited || bounded) && settings.perSearchCapUsd !== null && projected > settings.perSearchCapUsd) {
                if (wait && current.heldUsd > 0 && money(current.spentUsd + estimate) <= settings.perSearchCapUsd) throw new WaitForHolds();
                const message = "This search has reached its AI spending cap. No paid request was sent.";
                throw bounded ? new SearchCostLimitError(message) : new AiSearchAllowanceError(message);
            }
            // Check the shared budget inside the same queue that persists the hold.
            const daily = await dailyBudget(records);
            const budgetDay = daily.day;
            const committed = money(daily.committedUsd + estimate);
            const deny = (): never => {
                if (wait && current.heldUsd > 0 && money(daily.committedUsd - current.heldUsd + estimate) <= dailyAiLimit(process.env, now()))
                    throw new WaitForHolds();
                throw new AiSearchAllowanceError("The daily AI budget is used up. Try again after midnight Central.");
            };
            if (!Number.isFinite(committed) || committed > dailyAiLimit(process.env, now())) deny();
            const attemptId = randomUUID();
            const reservation: AiReservation = { searchId: context.searchId, attemptId, stage, budgetDay,
                model: (body as { model: string }).model, ...(bounded ? { bounded: true } : {}) };
            // The global hold must bound even non-search calls, independent of
            // the legacy per-stage estimator and the account's credit status.
            if (pool) {
                const bound = reserveRawRequestUsd(body, countedInputTokens, processing);
                if (signal?.aborted) return { stopped: signal.reason }; // Other callers may share this edit.
                if (pool.needsPreflight(budgetDay, bound)) return { preflightDay: budgetDay };
                if (!await pool.hold(budgetDay, reservation, bound).catch(unavailable)) deny();
                if (centralDay(now()) !== budgetDay) return accounting("The spending day changed. Please retry.");
            }
            daily.committedUsd = committed;
            current.heldUsd = money(current.heldUsd + estimate); current.open[attemptId] = estimate; current.attempts++;
            edit.dirty = true;
            return reservation;
        }, true);
    }
    return {
        useOpeningSearches(lookup: typeof openingSearches) { openingSearches = lookup; },
        /** A stopping app returns what it was granted from the day's shared budget and never used. */
        async returnUnused() { await pool?.giveBack(); },
        async sharedDailyBudget() {
            const daily = await dailyBudget(await book());
            const global = pool ? await pool.committed(daily.day).catch(unavailable) : 0;
            if (pool && centralDay(now()) !== daily.day) return accounting("The spending day changed. Please retry.");
            const committedUsd = Math.max(global, daily.committedUsd);
            // Only a view: an unreadable total leaves it out and never blocks anything.
            const spentUsd = spent ? await spent(daily.day).then(money, () => null) : null;
            return { ...daily, committedUsd, limitUsd: dailyAiLimit(process.env, now()),
                spentUsd, setAsideUsd: spentUsd === null ? null : money(Math.max(0, committedUsd - spentUsd)) };
        },
        async status() {
            const value = await control();
            if (!value) return { enabled: true, configured: false, paused: true, perSearchCapUsd: null as number | null,
                pauseReason: "Paid AI is paused because its spending control is not set up." as string | null };
            return { enabled: true, configured: true, paused: value.paused, perSearchCapUsd: value.perSearchCapUsd, pauseReason: value.pauseReason ?? null };
        },
        async summary(searchId?: string) {
            if (searchId !== undefined && !UUID.test(searchId)) return accounting("A valid search ID is required to read its spending summary.");
            const settings = await control(), records = await book();
            const accounts = searchId ? records.searches[searchId] ? [records.searches[searchId]] : [] : Object.values(records.searches);
            const spent = accounts.reduce((sum, item) => sum + item.spentUsd, 0), held = accounts.reduce((sum, item) => sum + item.heldUsd, 0);
            const configuredCap = settings?.perSearchCapUsd ?? null;
            const account = searchId ? records.searches[searchId] : undefined;
            const ceiling = rawCapFor(account);
            const cap = account?.rawSearch || account?.buyNow || account?.find ? Math.min(configuredCap ?? ceiling, ceiling) : configuredCap;
            return { configured: Boolean(settings), paused: settings?.paused ?? true, searchId: searchId ?? null, capUsd: cap,
                committedUsd: money(spent + held), settledUsd: money(spent), heldUsd: money(held),
                remainingUsd: searchId && cap !== null ? money(Math.max(0, cap - spent - held)) : null,
                attempts: accounts.reduce((sum, item) => sum + item.attempts, 0),
                unsettledAttempts: accounts.reduce((sum, item) => sum + Object.keys(item.open).length, 0) };
        },
        /** Local configuration only; no HTTP route changes it. */
        async configure(update: { paused: boolean; perSearchCapUsd: number | null; pauseReason?: string }) {
            pending = undefined; // A configuration change is a barrier for new holds.
            return serial(async () => {
                if (update.perSearchCapUsd !== null && !(update.perSearchCapUsd >= 0 && update.perSearchCapUsd <= AI_SEARCH_HARD_CAP_USD))
                    accounting(`A per-search cap must be between $0 and $${AI_SEARCH_HARD_CAP_USD}.`);
                await writeJsonAtomic(controlFile, { version: 1, ...update });
            });
        },
        async reserve(body: unknown, context: AiUsageContext, stage?: SearchSpendStage, signal?: AbortSignal, countedInputTokens?: number | null, waitForHolds = true): Promise<AiReservation> {
            signal?.throwIfAborted();
            const estimate = estimateRequestUsd(body, stage === "grade" || stage === "mint" ? requestTier(context, stage) : aiTier());
            const deadline = Date.now() + (waitForHolds ? holdWaitMs : 0);
            let checkedDay: string | undefined;
            for (;;) {
                try {
                    signal?.throwIfAborted();
                    const result = await reserveOnce(body, context, estimate, stage, Date.now() < deadline, countedInputTokens, signal);
                    if ("stopped" in result) throw result.stopped;
                    if (!("preflightDay" in result)) return result;
                    // No grant has been requested. Wait outside the ledger lease
                    // and queue, then validate pause, caps and balance again.
                    signal?.throwIfAborted();
                    if (checkedDay || !pool) return accounting("Shared spending readiness expired.");
                    checkedDay = result.preflightDay;
                    await pool.preflight(checkedDay).catch(unavailable);
                    signal?.throwIfAborted();
                    if (centralDay(now()) !== checkedDay) return accounting("The spending day changed. Please retry.");
                } catch (error) {
                    if (!(error instanceof WaitForHolds)) throw error;
                    checkedDay = undefined; // A legitimate wait for existing receipts can outlast an idle connection.
                    signal?.throwIfAborted();
                    await new Promise(resolve => setTimeout(resolve, 250));
                    signal?.throwIfAborted();
                }
            }
        },
        /** Books the reported cost and returns it, or null when there was nothing left to settle. */
        async settle(reservation: AiReservation | null, result: any): Promise<number | null> {
            if (!reservation) return null;
            let charge: { held: number; actual: number; attempts: number; bounded: boolean; pendingUsd: number } | undefined;
            await updateLedger(async edit => {
                const records = edit.records, current = records.searches[reservation.searchId];
                const held = current?.open[reservation.attemptId];
                if (!current || held === undefined) return;
                // An incomplete receipt keeps the cautious estimate as the cost.
                const knownTier = ["default", "standard", "priority", "fast", "flex", "batch"].includes(result?.service_tier);
                const bounded = current.rawSearch || reservation.bounded;
                const actual = bounded ? knownTier ? boundedReportedUsd(reservation.model, result) ?? held : held : reportedUsd(reservation.model, result) ?? held;
                if (records.daily && records.daily.day === reservation.budgetDay)
                    records.daily.committedUsd = money(Math.max(0, records.daily.committedUsd - held + actual));
                delete current.open[reservation.attemptId];
                current.heldUsd = money(Math.max(0, current.heldUsd - held));
                current.spentUsd = money(current.spentUsd + actual);
                charge = { held, actual, attempts: current.attempts, bounded: !!bounded, pendingUsd: current.heldUsd };
                edit.dirty = true;
                if (actual > held * (bounded ? 1 : 1.5)) edit.pause = true;
            });
            // Reuse credit only after a durable settlement and a complete receipt.
            // Missing receipts, duplicate settlements and crashes cannot free money.
            if (charge && pool && ["default", "standard", "priority", "fast", "flex", "batch"].includes(result?.service_tier)) {
                const paid = boundedReportedUsd(reservation.model, result);
                if (paid !== null) pool.settle(reservation, paid);
            }
            if (charge) recordCharge(reservation.model, charge.actual);
            if (charge) observe(() => ({ table: "ai_costs", key: digest(reservation.attemptId), search: reservation.searchId,
                data: { model: reservation.model, stage: reservation.stage, budgetDay: reservation.budgetDay,
                    basis: chargeBasis(reservation.model, result, charge!.bounded), ...charge } }));
            return charge?.actual ?? null;
        },
    };
}
export const aiSpending = createAiSpendingGuard();
