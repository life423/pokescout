import { useId, useRef } from "react";
import { useDialog } from "../../useDialog";
import styles from "./RunningSearch.module.css";

/** Another page asked for a new search while one is still running. Starting it ends that one's checks, so the person chooses.
 * `onClose` (Escape, Back or a tap outside) changes nothing. */
export function RunningSearch({ running, card, edits, onKeep, onReplace, onClose }: { running: string; card: string; /** Its words have to change first, so it is only filled in. */ edits?: boolean; onKeep: () => void; onReplace: () => void; onClose: () => void }) {
    const panel = useRef<HTMLDivElement>(null), heading = useId(), details = useId();
    useDialog(true, panel, onClose);
    return <div className={styles.root}>
        <div className={styles.backdrop} onClick={onClose} />
        <div ref={panel} className={styles.panel} role="alertdialog" aria-modal="true" aria-labelledby={heading} aria-describedby={details}>
            <h2 id={heading}>A search is still running</h2>
            <p id={details}>Find is still checking copies of <strong>{running}</strong>. It can only run one search at a time, and stopping this one loses its progress so far.</p>
            <button type="button" className={styles.keep} onClick={onKeep}>Keep searching for {running}</button>
            <button type="button" className={styles.replace} onClick={onReplace}>{edits ? `Stop and change the words for ${card}` : `Stop and search for ${card}`}</button>
        </div>
    </div>;
}
