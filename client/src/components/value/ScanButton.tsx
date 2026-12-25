import { useRef, useState } from "react";
import { flushSync } from "react-dom";
import { reducedMotion } from "../../motion.ts";
import styles from "./ScanButton.module.css";

// The way into the camera on phones and tablets. It starts as a big box; the person can fold it into a small button inside
// the search field, and it stays that way on this device. Either size opens the camera in one tap.

const KEY = "pokescout.scan-small";
const load = () => { try { return localStorage.getItem(KEY) === "1"; } catch { return false; } };
const save = (small: boolean) => { try { if (small) localStorage.setItem(KEY, "1"); else localStorage.removeItem(KEY); } catch { /* storage is off: the choice lasts until the page closes */ } };

let turns = 0;
/** Changes the page so the scan button glides between its two sizes. Browsers without view transitions switch at once. */
export function glide(change: () => void) {
    if (!document.startViewTransition || reducedMotion()) { flushSync(change); return; }
    // The moving parts are named only while they move: a named element is its own layer, which would trap the suggestions list.
    const root = document.documentElement, turn = String(++turns);
    root.dataset.glide = turn;
    const { ready, finished } = document.startViewTransition(() => flushSync(change));
    // A second change cuts the first short, which rejects this; the page itself is already right.
    ready.catch(() => undefined);
    void finished.finally(() => { if (root.dataset.glide === turn) delete root.dataset.glide; });
}

/** The person's choice of size, kept on this device. */
export function useScanSize() {
    const [small, setSmall] = useState(load);
    return [small, (next: boolean) => { save(next); glide(() => setSmall(next)); }] as const;
}

/** Big, it fills the row and can be folded; small, it is an icon with one word inside the search field. */
export function ScanButton({ small, again, onScan, onMinimize }: { small: boolean; again: boolean; onScan: () => void; onMinimize: () => void }) {
    const button = useRef<HTMLButtonElement>(null);
    const label = again ? "Scan another card" : "Scan a card";
    return <div className={styles.scan} data-small={small || undefined}>
        <button ref={button} type="button" className={styles.open} onClick={onScan} aria-label={small ? label : undefined}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" /><rect x="8.5" y="7" width="7" height="10" rx="1.2" /></svg>
            {small ? <span>Scan</span> : <span><strong>{label}</strong><small>The photo takes itself</small></span>}
        </button>
        {!small && <button type="button" className={styles.minimize} aria-label="Minimize Scan" onClick={() => { onMinimize(); button.current?.focus({ preventScroll: true }); }}>
            <SizeIcon to="small" /><span>Minimize</span>
        </button>}
    </div>;
}

/** Brings the big box back. It mirrors Minimize: the same two arrows, pointing out. */
export function ExpandScan({ onExpand }: { onExpand: () => void }) {
    return <button type="button" className={styles.expand} onClick={onExpand}><SizeIcon to="big" />Expand Scan</button>;
}

/** Two arrows on a diagonal: pointing in to shrink, out to grow. */
const SizeIcon = ({ to }: { to: "small" | "big" }) => <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={to === "small" ? "M20 4l-6 6M14 5v5h5M4 20l6-6M10 19v-5H5" : "M14 10l6-6M15 4h5v5M10 14l-6 6M9 20H4v-5"} /></svg>;
