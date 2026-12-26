import { useEffect } from "react";
import type { SearchStart } from "./components/find/CardSearch.tsx";

// A page left open keeps the code it opened with after the site is updated. Every answer names the page the server has now
// (server/lib/page-build.ts), so an older page opens itself again once that can't lose anything: when a search starts,
// or when Find is empty and nobody is using it.

const TRIED = "pokescout:updated-to", CARRIED = "pokescout:search-after-update";
const IDLE_MS = 60_000, LOOK_MS = 15_000, CARRY_MS = 60_000;
/** The page this tab runs. Development has none, so nothing here happens there. */
const mine = typeof document === "undefined" ? undefined : document.querySelector<HTMLMetaElement>('meta[name="pokescout-page"]')?.content;
const holds = new Set<string>();
let newest: string | undefined, usedAt = Date.now();

const waiting = () => {
    if (!mine || !newest || newest === mine) return false;
    // Once for each version, so a server that still sends the old page can't make the tab reload over and over.
    try { return sessionStorage.getItem(TRIED) !== newest; } catch { return false; }
};
function reload(search?: SearchStart): boolean {
    try {
        sessionStorage.setItem(TRIED, newest!);
        if (search) sessionStorage.setItem(CARRIED, JSON.stringify({ search, at: Date.now() }));
    } catch { return false; }
    window.location.reload();
    return true;
}
/** Reads which page the server has now from any of its answers. */
export function noteServerPage(response: Response) {
    newest = response.headers.get("X-Pokescout-Page") || newest;
}
/** While `held`, the page has something a reload would lose. */
export function useHold(name: string, held: boolean) {
    useEffect(() => {
        if (!held) return;
        holds.add(name);
        return () => { holds.delete(name); };
    }, [name, held]);
}
/** Moves a search that is about to start to the updated page. False: run it here. `holder` is the hold of the page starting it. */
export function searchOnUpdatedPage(search: SearchStart, holder: string): boolean {
    return waiting() && [...holds].every(name => name === holder) && reload(search);
}
/** Reloads an older page while it is empty and unused. `check` asks the server something, for a page that has been quiet a long time. */
export function watchForUpdates(check: () => void) {
    if (!mine) return () => {};
    const look = () => {
        if (!waiting() || holds.size || !document.hidden && Date.now() - usedAt < IDLE_MS) return;
        reload();
    };
    const used = () => { usedAt = Date.now(); };
    const events = ["pointerdown", "keydown", "input", "focus", "scroll", "touchstart"] as const;
    for (const name of events) window.addEventListener(name, used, { capture: true, passive: true });
    document.addEventListener("visibilitychange", look);
    const looking = window.setInterval(look, LOOK_MS), asking = window.setInterval(check, 15 * 60_000);
    return () => {
        for (const name of events) window.removeEventListener(name, used, { capture: true });
        document.removeEventListener("visibilitychange", look);
        clearInterval(looking); clearInterval(asking);
    };
}
/** The search the older page handed over, given once. An old one is dropped: a search costs money. */
export const carriedSearch = ((): SearchStart | undefined => {
    try {
        const saved = JSON.parse(sessionStorage.getItem(CARRIED) ?? "null") as { search: SearchStart; at: number } | null;
        sessionStorage.removeItem(CARRIED);
        return saved && Date.now() - saved.at < CARRY_MS ? saved.search : undefined;
    } catch { return undefined; }
})();
