import { useEffect, useRef, useState, type CSSProperties } from "react";
import { STAGES, STAGE_INDEX, useSearchProgress, type SearchStage } from "../search-stages.ts";
import styles from "./SearchButton.module.css";

/** The search button: at rest it starts a search; while one runs it fills in the colour of the
 * current stage; when deals are ready it finishes with a check and takes you to them. */
export function SearchButton({ busy, stage, work, graded, partial, picks, onStop, onShowPicks }: {
    busy: boolean; graded: boolean; stage: SearchStage; work: { planned: number; identified: number; matched: number; assessed: number };
    /** Top picks from a finished, current search; 0 when there is nothing to show. */
    partial?: boolean; picks: number; onStop: () => void; onShowPicks: () => void;
}) {
    const progress = useSearchProgress(busy, stage, work, graded);
    const current = STAGES[STAGE_INDEX[stage]]!;
    // The finish plays once, when a running search ends with picks.
    const wasBusy = useRef(busy);
    const [finishing, setFinishing] = useState(false);
    useEffect(() => {
        if (busy) setFinishing(false);
        else if (wasBusy.current && picks > 0) setFinishing(true);
        wasBusy.current = busy;
    }, [busy, picks]);
    const done = !busy && picks > 0;
    const state = busy ? "busy" : done ? "done" : "idle";
    const style = { "--fill": busy ? progress : done ? 1 : 0, "--stage": done ? STAGES[4].color : current.color } as CSSProperties;
    return <div className={styles.action} data-state={state}>
        <button type="submit" className={styles.button} style={style} data-finishing={finishing && !partial ? "" : undefined} disabled={busy}
            aria-busy={busy} onClick={event => { if (done) { event.preventDefault(); onShowPicks(); } }}>
            <span className={styles.fill} aria-hidden="true" />
            {busy ? <span key={stage} className={styles.label}>{graded && stage === "reviewing" ? "Checking labels" : current.busyLabel}<span className={styles.dots} aria-hidden="true" /></span>
                : done && partial ? <span className={styles.label}>See {picks} checked offer{picks === 1 ? "" : "s"}</span>
                : done ? <span className={styles.label}><svg className={styles.check} aria-hidden="true" width="18" height="18" viewBox="0 0 18 18"><path d="M3.5 9.5l3.5 3.5 7.5-8" /></svg>
                    <span className={styles.doneText}>See your {picks} top pick{picks === 1 ? "" : "s"}</span></span>
                : <span className={styles.label}><span>Find<span className={styles.more}> deals</span></span></span>}
        </button>
        {busy && <button type="button" className={styles.stop} onClick={onStop} aria-label="Stop and show what's found" title="Stop and show what's found">
            <svg aria-hidden="true" width="12" height="12" viewBox="0 0 12 12"><rect x="1.5" y="1.5" width="9" height="9" rx="2" /></svg>
        </button>}
    </div>;
}
