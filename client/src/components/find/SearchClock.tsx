import { useEffect, useState } from "react";
import { clockText, USUAL } from "./search-time.ts";
import styles from "./SearchProgress.module.css";

/** How long the search has run, beside how long one usually takes. Without a start, such as after a reload, only the usual time. */
export function SearchClock({ startedAt, graded }: { startedAt: number | null; graded: boolean }) {
    const [now, setNow] = useState(Date.now), { words, slowMs } = USUAL[graded ? "graded" : "raw"];
    useEffect(() => {
        if (startedAt === null) return;
        const timer = setInterval(() => setNow(Date.now()), 1000);
        return () => clearInterval(timer);
    }, [startedAt]);
    const run = startedAt === null ? null : Math.max(0, now - startedAt);
    return <span className={styles.clock}>{run !== null && <><span role="timer" aria-label="Time so far">{clockText(run)}</span> · </>}{run !== null && run > slowMs ? "longer than usual" : `usually ${words}`}</span>;
}
