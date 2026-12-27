const key = "pokescout.page";
/** A page being reloaded lets go of its id well within this. */
const RELOAD_MS = 1500;

/** Holds the lock with this id's name until the page closes. */
const hold = (id: string) => new Promise<boolean>(resolve => {
    void navigator.locks.request(`${key}.${id}`, { signal: AbortSignal.timeout(RELOAD_MS) }, () => { resolve(true); return new Promise<never>(() => {}); }).catch(() => resolve(false));
});

/** An id for this open page. A reload keeps it. A duplicated tab starts with a copy of it, sees that the first tab still holds it,
 * takes one of its own and calls `copied`. An old browser can't tell the two apart, so there both tabs keep it:
 * a Stop in one may end the other's search, which is better than one left spending. */
export async function claimPage(copied: () => void): Promise<string> {
    try {
        const kept = sessionStorage.getItem(key), tells = Boolean(navigator.locks) && "timeout" in AbortSignal;
        if (kept) { if (!tells || await hold(kept)) return kept; copied(); }
        const id = crypto.randomUUID();
        sessionStorage.setItem(key, id);
        if (tells) await hold(id);
        return id;
    } catch { return crypto.randomUUID(); }
}
