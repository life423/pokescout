import type { createSearchRuns } from "./search-run.ts";

/** Longer than any request can wait to be admitted, and than any search runs. */
const KEEP_MS = 20 * 60_000;

/** What became of each request to search, under the name its page gave it. A page knows that name before the server
 * answers, so Stop works while a search is still being accepted, and a stopped request never starts one later. */
export function createAttempts(runs: Pick<ReturnType<typeof createSearchRuns>, "position" | "stop">) {
    const attempts = new Map<string, { at: number; stopped?: true; searchId?: string; run?: string }>();
    const key = (owner: string | undefined, attempt: string) => `${owner ?? "local"} ${attempt}`;
    const note = (name: string, value: { stopped: true } | { searchId: string; run?: string }) => {
        const now = Date.now();
        // Oldest first, so this ends at the first one still young.
        for (const [old, { at }] of attempts) { if (now - at < KEEP_MS) break; attempts.delete(old); }
        attempts.delete(name);
        attempts.set(name, { at: now, ...value });
    };
    return {
        stopped: (owner: string | undefined, attempt: string | undefined) => attempt !== undefined && attempts.get(key(owner, attempt))?.stopped === true,
        /** This request started, joined or watches the run the search holds now. */
        took(owner: string | undefined, attempt: string | undefined, searchId: string) {
            if (attempt !== undefined) note(key(owner, attempt), { searchId, run: runs.position(searchId)?.run });
        },
        /** Stop what this request started, or keep it from starting. One that shares its run with `keep` is left alone. */
        stop(owner: string | undefined, attempt: string, keep?: string) {
            const found = attempts.get(key(owner, attempt));
            if (!found?.searchId) { note(key(owner, attempt), { stopped: true }); return; }
            const kept = keep === undefined ? undefined : attempts.get(key(owner, keep));
            if (kept?.searchId === found.searchId) return;
            // The same search may have been started again since, by another request.
            if (runs.position(found.searchId)?.run === found.run) runs.stop(found.searchId);
        },
    };
}
