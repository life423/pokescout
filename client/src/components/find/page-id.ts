const key = "pokescout.page";
/** A page being reloaded lets go of its id well within this. */
const RELOAD_MS = 1500;

/** Holds the lock with this id's name until the page closes. */
const hold = (id: string) => new Promise<boolean>(resolve => {
    void navigator.locks.request(`${key}.${id}`, { signal: AbortSignal.timeout(RELOAD_MS) }, () => { resolve(true); return new Promise<never>(() => {}); }).catch(() => resolve(false));
});

const reloaded = () => (performance.getEntriesByType("navigation")[0] as PerformanceNavigationTiming | undefined)?.type === "reload";

/** An id for this open page. A reload keeps it. A duplicated tab starts with a copy of it, sees that the first tab still holds it,
 * takes one of its own and calls `copied`. An old browser without locks only keeps it when it says the page was reloaded. */
export async function claimPage(copied: () => void): Promise<string> {
    try {
        const kept = sessionStorage.getItem(key);
        if (kept && !navigator.locks && reloaded()) return kept;
        if (kept && navigator.locks) { if (await hold(kept)) return kept; copied(); }
        const id = crypto.randomUUID();
        sessionStorage.setItem(key, id);
        if (navigator.locks) await hold(id);
        return id;
    } catch { return crypto.randomUUID(); }
}
