import type { ReactNode } from "react";
import { PHOTO_GRADES_SHOWN } from "../../../../shared/photo-grades.ts";
import type { ShotKind } from "../../../../shared/scanner/capture-plan.ts";
import { PhotoGuide } from "./PhotoGuide.tsx";
import { GradeNotes } from "./GradeNotes.tsx";
import styles from "./GradeGuide.module.css";

/**
 * The Grade page before grading: the photo guide, the notes box and the Grade button, laid out by the
 * space it gets (one column on a phone, guide beside notes on a computer). The page owns the photos,
 * the notes and the call to the grader; this only shows them.
 */
export function GradeSetup({ photos, camera, notes, onNotes, onStep, onStart, onUpload, onFiles, onGrade, grading = false, allowance, myGrades, message, onRemove, removed, onRestore, busy, replacement, generic, unresolved }: {
    photos: Partial<Record<ShotKind, string>>;
    replacement?: string;
    unresolved?: string;
    generic?: ReadonlySet<ShotKind>;
    camera: boolean;
    notes: string;
    onNotes: (value: string) => void;
    onStep: (kind: ShotKind) => void;
    onStart: () => void;
    onUpload: () => void;
    onFiles: (files: File[]) => void;
    onGrade: () => void;
    grading?: boolean;
    /** e.g. "4 photo grades left". */
    allowance?: string | null;
    /** The "My grades" link for the page header, when the page wants it here. */
    myGrades?: ReactNode;
    message?: ReactNode;
    busy?: boolean;
    onRemove?: (kind: ShotKind) => void;
    removed?: ShotKind;
    onRestore?: () => void;
}) {
    const count = Object.values(photos).filter(Boolean).length, ready = !!photos.front && !!photos.back && !replacement && !unresolved;
    const status = unresolved ? "Change a photo before grading" : replacement ? "Replace the " + replacement + " to grade" :
        ready ? `${count} photos ready` : photos.front ? "Add the back to grade" : photos.back ? "Add the front to grade" : "Add the front and back to grade";
    return <div className={styles.setup}><div className={styles.layout}>
        <div className={styles.head}>
            <div>
                <h1 className={styles.title}><span>Grade</span> a card</h1>
                <p className={styles.lead}>Photograph your card {PHOTO_GRADES_SHOWN ? "for its PSA and CGC grades, its condition" : "to see its condition"}, what's holding it back, and what it's worth.</p>
            </div>
            {myGrades}
        </div>
        <PhotoGuide photos={photos} generic={generic} camera={camera} onStep={onStep} onStart={onStart} onUpload={onUpload} onFiles={onFiles} onRemove={busy ? undefined : onRemove} removed={removed} onRestore={busy ? undefined : onRestore}
            ready={ready} onGrade={ready && !grading && !busy ? onGrade : undefined} gradeNote={allowance} />
        <div className={styles.side}>
            <GradeNotes value={notes} onChange={onNotes} />
            <section className={`${styles.card} ${styles.go}`}>
                {/* Filled once it is the next thing to do; until then the guide's own button is. */}
                <button type="button" className={ready ? styles.primary : styles.secondary} onClick={onGrade} disabled={!ready || grading || busy}>{busy ? "Reading photos…" : grading ? "Grading…" : "Grade my card"}</button>
                <p>{[status, allowance].filter(Boolean).join(" · ")}</p>
                {unresolved && <p role="status">{unresolved}</p>}
                {message}
            </section>
        </div>
    </div></div>;
}
