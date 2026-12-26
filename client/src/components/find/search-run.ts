import type { CardSearchRequest, CardSearchResponse } from "../../../../shared/card-search.ts";
import type { DealEvaluation } from "../../../../shared/deals.ts";
import type { PrintingGroup, RecentSales, ReviewEntry, SearchRunEvent, StreamHandover, WorkflowOutcome, WorkflowPhase } from "../../../../shared/search-pipeline.ts";

// The server runs every search stage. The browser starts or reattaches to a
// run and draws its events; it never reviews, ranks or prices listings itself.

const key = "pokescout.pendingSearch", cardKey = "pokescout.pendingSearchCard";
/** The search to reattach to after a refresh, until it finishes. */
export function rememberSearch(id: string | null, card = "") {
    try {
        if (id) { sessionStorage.setItem(key, id); sessionStorage.setItem(cardKey, card); }
        else { sessionStorage.removeItem(key); sessionStorage.removeItem(cardKey); }
    } catch { /* Searches still run with browser storage disabled. */ }
}
export function pendingSearch() {
    try { return sessionStorage.getItem(key); } catch { return null; }
}
/** The button that reattaches to it. After a refresh nothing else on the page says which card it was for. */
export function resumeLabel(): string {
    let card: string | null = null;
    try { card = sessionStorage.getItem(cardKey); } catch { /* the button still works without a name */ }
    return card ? `Resume ${card} search` : "Resume search";
}

export interface SearchRunHandlers {
    batch(data: CardSearchResponse, criteria: CardSearchRequest): void;
    phase(phase: WorkflowPhase, total: number): void;
    started(listingId: string): void;
    reviewed(listingId: string, entry: ReviewEntry, completed: number): void;
    resolved(group: PrintingGroup): void;
    preview(evaluation: DealEvaluation | null): void;
    skipped(looks: number, checks: number): void;
    sales(sales: RecentSales | null): void;
}
export type SearchRunResult = { kind: "outcome"; outcome: WorkflowOutcome } | { kind: "refused"; message: string } | { kind: "stopped" };

const headers = { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" };

export class SearchInterrupted extends Error {
    /** `ended`: the server no longer has this run, so watching it again is no use. */
    constructor(readonly ended = false) { super("Connection lost before the search finished."); }
}

/** Seconds before each try at getting a lost connection back. One that held for STEADY_MS starts them over. */
const RETRY_AFTER = [0, 1, 2, 4, 8, 8], STEADY_MS = 10_000;
/** Resolves after `seconds`, once the page is in front: a phone cuts off an app in the background. */
async function readyToRetry(seconds: number, signal = new AbortController().signal) {
    const until = (start: (done: () => void) => () => void) => new Promise<void>((resolve, reject) => {
        const finish = () => { stop(); signal.removeEventListener("abort", cancel); resolve(); };
        const cancel = () => { stop(); reject(signal.reason); };
        const stop = start(finish);
        signal.addEventListener("abort", cancel, { once: true });
    });
    signal.throwIfAborted();
    if (seconds) await until(done => { const timer = setTimeout(done, seconds * 1000); return () => clearTimeout(timer); });
    if (document.hidden) await until(done => {
        const shown = () => { if (!document.hidden) done(); };
        document.addEventListener("visibilitychange", shown);
        return () => document.removeEventListener("visibilitychange", shown);
    });
}

/** Start ("run") or reattach to ("run/continue") a search and follow it to its outcome, over as many connections as it takes.
 * A lost connection is picked up again by watching the same run, which never starts new checks. */
export async function streamSearchRun(route: "run" | "run/continue", body: object, handlers: SearchRunHandlers, signal: AbortSignal,
    onResponse?: () => void): Promise<SearchRunResult> {
    let searchId: string | undefined, tries = 0;
    const known = (id: string | null) => { if (id) searchId = id; };
    for (;;) {
        const began = Date.now();
        try {
            const result = await followStream(route, body, handlers, signal, known, onResponse);
            if (!("type" in result)) return result;
            route = "run/continue"; body = { searchId: result.searchId, from: result.from };
        } catch (error) {
            if (Date.now() - began > STEADY_MS) tries = 0;
            if (!(error instanceof SearchInterrupted) || error.ended || !searchId || tries >= RETRY_AFTER.length) throw error;
            await readyToRetry(RETRY_AFTER[tries++], signal);
            route = "run/continue"; body = { searchId, follow: true };
        }
        onResponse = undefined;
    }
}
async function followStream(route: "run" | "run/continue", body: object, handlers: SearchRunHandlers, signal: AbortSignal,
    known: (searchId: string | null) => void, onResponse?: () => void): Promise<SearchRunResult | StreamHandover> {
    const response = await fetch(`/api/card-search/${route}`, { method: "POST", headers, body: JSON.stringify(body), signal }).catch(() => {
        signal.throwIfAborted();
        throw new SearchInterrupted();
    });
    onResponse?.();
    if (!response.ok && "follow" in body) throw new SearchInterrupted(response.status < 500);
    if (!response.ok) {
        const refusal = await response.json().catch(() => null) as { error?: string } | null;
        // Out of searches for today is a calm note, not an error.
        if (response.status === 402) return { kind: "refused", message: refusal?.error ?? "You've used today's free search. Your next free search is ready at midnight Central." };
        if (response.status === 400 || response.status === 404) rememberSearch(null);
        throw new Error(refusal?.error || "The search could not start. Try again.");
    }
    if (!response.body) throw new Error("No search updates were received.");
    known(response.headers.get("X-Search-Id"));
    const reader = response.body.getReader(), decoder = new TextDecoder();
    let buffer = "";
    try {
        for (;;) {
            const { value, done } = await reader.read().catch(() => {
                signal.throwIfAborted();
                throw new SearchInterrupted();
            });
            signal.throwIfAborted();
            buffer += decoder.decode(value, { stream: !done });
            const lines = buffer.split("\n");
            buffer = done ? "" : lines.pop()!;
            for (const line of lines) {
                if (!line.trim()) continue;
                let event: SearchRunEvent | StreamHandover;
                try { event = JSON.parse(line); }
                catch (error) {
                    // A connection lost mid-line is an interruption, not a broken search.
                    if (done) throw new SearchInterrupted();
                    throw error;
                }
                switch (event.type) {
                    case "batch": known(event.data.searchId); rememberSearch(event.data.searchId, event.criteria.name); handlers.batch(event.data, event.criteria); break;
                    case "phase": handlers.phase(event.phase, event.total); break;
                    case "started": handlers.started(event.listingId); break;
                    case "reviewed": handlers.reviewed(event.listingId, event.entry, event.completed); break;
                    case "resolved": handlers.resolved(event.group); break;
                    case "skipped": handlers.skipped(event.looks, event.checks); break;
                    case "preview": handlers.preview(event.evaluation); break;
                    case "sales": handlers.sales(event.sales); break;
                    case "outcome":
                        if (event.outcome.status !== "partial" || event.outcome.canContinue === false) rememberSearch(null);
                        return { kind: "outcome", outcome: event.outcome };
                    case "reconnect": return event;
                    case "stopped": return { kind: "stopped" };
                    case "error": throw new Error(event.message);
                }
            }
            if (done) throw new SearchInterrupted();
        }
    } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
}

/** Stop a search on the server. Closing the page alone lets it finish. */
export function stopSearchRun(searchId: string | undefined) {
    if (!searchId) return;
    rememberSearch(null);
    void sendStop(searchId);
}
/** Keeps trying until the server has answered, since a search nobody stopped goes on spending. */
async function sendStop(searchId: string) {
    for (const wait of [0, ...RETRY_AFTER.slice(1), 30]) {
        if (wait) await readyToRetry(wait);
        const response = await fetch("/api/card-search/run/stop", { method: "POST", headers, body: JSON.stringify({ searchId }), keepalive: true }).catch(() => null);
        if (response && response.status < 500) return;
    }
}
