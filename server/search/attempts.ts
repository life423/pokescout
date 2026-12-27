import type { createSearchRuns } from "./search-run.ts";

/** Longer than any request can wait to be admitted, and than any search runs. */
const KEEP_MS = 20 * 60_000;

/** `asking`: still being accepted. `stopped`: may never start. `replaced`: its person went on with the search, so a late Stop no longer counts.
 * Otherwise it started, joined or watches this one `run` of the search. */
type Attempt = { asking: true } | { stopped: true } | { replaced: true } | { searchId: string; run?: string };

/** What became of each request to search, under the name its page gave it. A page knows that name before the server
 * answers, so Stop works while a search is still being accepted, and a page that lost the answer can still find its search. */
export function createAttempts(runs: Pick<ReturnType<typeof createSearchRuns>, "position" | "stop">) {
    const attempts = new Map<string, Attempt & { at: number }>();
    const key = (owner: string | undefined, attempt: string) => `${owner ?? "local"} ${attempt}`;
    const note = (name: string, value: Attempt) => {
        const now = Date.now();
        // Oldest first, so this ends at the first one still young.
        for (const [old, { at }] of attempts) { if (now - at < KEEP_MS) break; attempts.delete(old); }
        attempts.delete(name);
        attempts.set(name, { at: now, ...value });
    };
    const stopped = (owner: string | undefined, attempt: string | undefined) => {
        const found = attempt === undefined ? undefined : attempts.get(key(owner, attempt));
        return Boolean(found && "stopped" in found);
    };
    return {
        stopped,
        /** Its request already led to a search, so the same one arriving late starts nothing. */
        answered: (owner: string | undefined, attempt: string | undefined) => attempt !== undefined && "searchId" in (attempts.get(key(owner, attempt)) ?? {}),
        isAsking: (owner: string | undefined, attempt: string) => "asking" in (attempts.get(key(owner, attempt)) ?? {}),
        asking(owner: string | undefined, attempt: string | undefined) {
            if (attempt !== undefined && !attempts.has(key(owner, attempt))) note(key(owner, attempt), { asking: true });
        },
        /** This request started, joined or watches the run the search holds now. */
        took(owner: string | undefined, attempt: string | undefined, searchId: string) {
            if (attempt !== undefined) note(key(owner, attempt), { searchId, run: runs.position(searchId)?.run });
        },
        /** The request was turned away without a search. */
        refused(owner: string | undefined, attempt: string | undefined) {
            const name = attempt === undefined ? undefined : key(owner, attempt), found = name && attempts.get(name);
            if (found && "asking" in found) attempts.delete(name!);
        },
        /** The search a request became. One the server hasn't seen may still be on its way, so it is kept from ever starting. */
        find(owner: string | undefined, attempt: string): string | null {
            const found = attempts.get(key(owner, attempt));
            if (!found) note(key(owner, attempt), { stopped: true });
            return found && "searchId" in found ? found.searchId : null;
        },
        /** Stop what this request started, or keep it from starting. One that shares its run with `keep` is left alone. */
        stop(owner: string | undefined, attempt: string, keep?: string) {
            const found = attempts.get(key(owner, attempt));
            if (found && "replaced" in found) return;
            if (!found || !("searchId" in found)) { note(key(owner, attempt), { stopped: true }); return; }
            const kept = keep === undefined ? undefined : attempts.get(key(owner, keep));
            if (kept && "searchId" in kept && kept.searchId === found.searchId) return;
            // The same search may have been started again since, by another request.
            if (runs.position(found.searchId)?.run === found.run) runs.stop(found.searchId);
        },
        replaced(owner: string | undefined, attempt: string | undefined) { if (attempt !== undefined) note(key(owner, attempt), { replaced: true }); },
    };
}
