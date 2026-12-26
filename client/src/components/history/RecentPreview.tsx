import { useEffect, useRef, useState, type ReactNode } from "react";
import type { HistoryEntry } from "../../../../shared/history.ts";
import { loadHistory } from "./load.ts";
import { EntryRow } from "./parts.tsx";
import { HISTORY_NAME } from "./words.ts";
import styles from "./History.module.css";

const COUNT = 3;

/** The newest few, with a card looked up the same way twice shown once. */
export function latest(entries: HistoryEntry[]): HistoryEntry[] {
    const seen = new Map<string, HistoryEntry>();
    for (const entry of entries) { const key = JSON.stringify([entry.kind, entry.name, entry.detail, entry.same ?? entry.limits]); if (!seen.has(key)) seen.set(key, entry); }
    return [...seen.values()].slice(0, COUNT);
}

/** The last few recent cards, on Find's start screen on a phone (Andrew, Dec 25). Someone with none yet, or whose list
 * didn't load, sees `children` instead. `active` is false while another page is showing, so coming back reads the list again. */
export function RecentPreview({ active, flips, onOpen, onSeeAll, children }: { active: boolean; flips: boolean; onOpen: (entry: HistoryEntry) => void; onSeeAll: () => void; children: ReactNode }) {
    const [entries, setEntries] = useState<HistoryEntry[] | null>(null);
    const page = useRef<HTMLElement>(null), left = useRef({ id: "", top: 0 });
    useEffect(() => {
        if (!active) return;
        // Back from one lands where it was opened.
        if (left.current.id) {
            window.scrollTo({ top: left.current.top });
            page.current?.querySelector<HTMLElement>(`[data-entry="${left.current.id}"]`)?.focus({ preventScroll: true });
            left.current = { id: "", top: 0 };
        }
        const controller = new AbortController();
        // An answer without a list counts as none: this is an extra, and must never take Find down with it.
        loadHistory({ flips }, controller.signal).then(list => { if (!controller.signal.aborted) setEntries(Array.isArray(list.entries) ? latest(list.entries) : []); },
            () => { if (!controller.signal.aborted) setEntries(current => current ?? []); });
        return () => controller.abort();
    }, [active]);
    if (entries && !entries.length) return children;
    return <section ref={page} className={`${styles.page} ${styles.recent}`} aria-labelledby="recent-title" aria-busy={!entries}>
        <header className={styles.recentHead} data-waiting={!entries || undefined}>
            <h3 id="recent-title">{HISTORY_NAME}</h3>
            <button type="button" onClick={onSeeAll} aria-label={`See all ${HISTORY_NAME.toLowerCase()}`}>See all</button>
        </header>
        <ul className={styles.rows}>{entries ? entries.map(entry => <li key={entry.id}><EntryRow entry={entry} onOpen={() => { left.current = { id: entry.id, top: window.scrollY }; onOpen(entry); }} /></li>)
            : Array.from({ length: COUNT }, (_, n) => <li key={n} className={styles.waiting} />)}</ul>
    </section>;
}
