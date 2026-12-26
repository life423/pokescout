import type { NoteAnswer } from "../../../../shared/scanner/grade-notes.ts";
import { conditionNote } from "../../../../shared/photo-grades.ts";
import styles from "./GradeGuide.module.css";

/** "Your notes, answered": one plain answer per note. Nothing shows when there were no notes. */
export function NotesAnswered({ answers, condition }: { answers: readonly NoteAnswer[]; condition: string | null }) {
    if (!answers.length) return null;
    return <section className={styles.answers} aria-labelledby="notes-answered">
        <h2 id="notes-answered">Your notes, answered</h2>
        <ul>
            {answers.map((item, index) => <li key={index}>
                <p className={styles.said}>{item.kind === "question" ? "You asked" : "You said"}: <q>{item.said}</q></p>
                <p className={styles.answer}>{conditionNote(item.answer, condition)}</p>
            </li>)}
        </ul>
    </section>;
}

/** The end of every result: start fresh, or see every saved grade. */
export function GradeResultActions({ onAgain, onMyGrades, saved = true, main = true }: { /** False while something else on the screen holds the one filled button. */ main?: boolean; onAgain: () => void; onMyGrades: () => void; saved?: boolean }) {
    return <div className={styles.resultActions}>
        <div className={styles.buttons}>
            <button type="button" className={main ? styles.primary : styles.secondary} onClick={onAgain}>Grade another card</button>
            <button type="button" className={styles.secondary} onClick={onMyGrades}>View my grades</button>
        </div>
        {saved && <p className={styles.saved} role="status">Saved to My grades.</p>}
    </div>;
}
