import { useId } from "react";
import { toggleNoteLine, MAX_NOTES_LENGTH, NOTE_CHIPS } from "../../../../shared/scanner/grade-notes.ts";
import styles from "./GradeGuide.module.css";

/** "Anything the photos might miss?": the owner's notes, which the grader weighs and answers in the result. */
export function GradeNotes({ value, onChange }: { value: string; onChange: (value: string) => void }) {
    const id = useId();
    return <section className={styles.card}>
        <label className={styles.notesLabel} htmlFor={id}>Anything the photos might miss?</label>
        <p className={styles.sub} id={`${id}-hint`}>Tell us what you see in person, or ask a question. We take it into the grade and answer it in your result.</p>
        <textarea id={id} className={styles.notes} value={value} maxLength={MAX_NOTES_LENGTH} aria-describedby={`${id}-hint ${id}-count`}
            placeholder="For example: there's more scratching on the holo than the photos show." onChange={event => onChange(event.target.value)} />
        <div className={styles.chips} role="group" aria-label="Add a common note">
            {NOTE_CHIPS.map(chip => <button key={chip.label} type="button" className={styles.chip} aria-pressed={value.includes(chip.text)} onClick={() => onChange(toggleNoteLine(value, chip.text, MAX_NOTES_LENGTH))}>{chip.label}</button>)}
        </div>
        <div className={styles.notesMeta}><span>Optional</span><span id={`${id}-count`}>{value.length} / {MAX_NOTES_LENGTH}</span></div>
    </section>;
}
