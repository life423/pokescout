import type { Dispatch } from "react";
import { readyToSend, type CaptureAction, type CaptureState } from "../../../../shared/scanner/capture-session.ts";
import { SCAN_ISSUE_TEXT } from "../../../../shared/scanner/quality.ts";
import { CheckIcon, CloseIcon, TipIcon } from "./icons.tsx";
import { RemovedPhoto, RemovePhoto } from "./RemovePhoto.tsx";
import styles from "./GuidedCapture.module.css";
import { MAX_NOTES_LENGTH } from "../../../../shared/scanner/grade-notes.ts";
import type { CapturedShot } from "../../../../shared/scanner/capture-bundle.ts";

export interface GradeReview {
    replace?: CapturedShot;
    unresolved?: { shots: CapturedShot[]; reason: string };
    notes: string;
    onNotes: (notes: string) => void;
    allowance: string | null;
}

export function unchangedEvidence(current: CaptureState["shots"], previous: GradeReview["unresolved"]) {
    return !!previous && previous.shots.length === Object.values(current).filter(Boolean).length &&
        previous.shots.every(shot => current[shot.kind]?.image.dataUrl === shot.image.dataUrl);
}

/** The set before sending. Whatever is here can be sent: tips are advice, skipped steps are fine. */
export function ReviewScreen({ state, dispatch, grade, onClose, onSend }: { state: CaptureState; dispatch: Dispatch<CaptureAction>; grade?: GradeReview; onClose: () => void; onSend: () => void }) {
    const count = state.plan.filter(step => state.shots[step.kind]).length;
    // One tip at most, for the first photo the checks would redo; never a list of what's missing.
    const tipStep = state.plan.find(step => state.shots[step.kind]?.quality.verdict === "retake")
        ?? state.plan.find(step => state.shots[step.kind]?.quality.verdict === "warn");
    const tipShot = tipStep ? state.shots[tipStep.kind] : undefined;
    const tipIssue = tipShot ? tipShot.quality.issues[0] ?? tipShot.quality.warnings[0] : undefined;
    const unchanged = unchangedEvidence(state.shots, grade?.unresolved);
    const sendable = readyToSend(state) && !unchanged;
    // A needed photo still missing (the back, after stepping out early): offer it instead of a dead Send button.
    const missing = sendable ? undefined : state.plan.find(step => step.required && !state.shots[step.kind]);
    const removed = state.removed && !state.shots[state.removed.kind] ? state.plan.find(step => step.kind === state.removed!.kind) : undefined;
    return <div className={styles.screen}>
        <header className={styles.top}>
            <button type="button" className={styles.round} onClick={onClose} aria-label="Close camera"><CloseIcon /></button>
            <p className={styles.title}>Your photos</p>
            <span className={styles.spacer} />
        </header>
        <div className={styles.pane}>
            <div className={styles.column}>
                <h2 className={styles.heading}>{count} photo{count === 1 ? "" : "s"} {grade ? "added" : "ready"}</h2>
                <ul className={styles.grid}>
                    {state.plan.map(step => {
                        const shot = state.shots[step.kind], soft = shot && shot.quality.verdict !== "good";
                        return <li key={step.kind}>
                            <button type="button" className={styles.thumb} onClick={() => dispatch({ type: "retake", kind: step.kind })}
                                aria-describedby={soft ? "tip-" + step.kind : undefined}
                                aria-label={shot ? `Retake the ${step.shortLabel.toLowerCase()} photo` : `Take the ${step.shortLabel.toLowerCase()} photo`}>
                                {shot ? <img src={shot.image.dataUrl} alt="" /> : <span className={styles.empty}>Add</span>}
                                {shot && (soft || !grade) && <span className={styles.badge} data-tip={soft || undefined} aria-hidden="true">{soft ? <TipIcon /> : <CheckIcon />}</span>}
                            </button>
                            {shot && <RemovePhoto name={step.shortLabel.toLowerCase()} onRemove={() => dispatch({ type: "remove", kind: step.kind })} />}
                            <p data-tip={soft || undefined}>{step.shortLabel}</p>
                            {soft && <span hidden id={"tip-" + step.kind}>{[...shot.quality.issues, ...shot.quality.warnings].map(issue => SCAN_ISSUE_TEXT[issue]).join(" ")}</span>}
                        </li>;
                    })}
                </ul>
                {removed && <RemovedPhoto key={removed.kind} name={removed.shortLabel} onUndo={() => dispatch({ type: "restore" })} />}
                {tipStep && tipIssue && <p className={styles.tipBox}><strong>Tip for {tipStep.shortLabel.toLowerCase()}:</strong> {SCAN_ISSUE_TEXT[tipIssue]} Retake it if you like.</p>}
                <p className={styles.info}>{unchanged ? grade?.unresolved?.reason : missing ? `The ${missing.shortLabel.toLowerCase()} is needed too. Tap any photo to redo it.` :
                    grade ? "Tap a photo to retake it. Front corner photos and a tilt are optional." : "Tap any photo to redo it. We use whatever you send."}</p>
                {grade && !missing && <>
                    <label className={styles.reviewNotes}>Notes for the grader
                        <textarea value={grade.notes} maxLength={MAX_NOTES_LENGTH} rows={2} placeholder="Optional" onChange={e => grade.onNotes(e.target.value)} />
                    </label>
                    {grade.allowance && <p className={styles.allowance}>{grade.allowance}</p>}
                </>}
                <div className={styles.actions}>
                    {tipStep && !missing && <button type="button" className={styles.secondary} onClick={() => dispatch({ type: "retake", kind: tipStep.kind })}>Retake {grade ? tipStep.shortLabel.toLowerCase() : "it"}</button>}
                    {missing ? <button type="button" className={styles.primary} onClick={() => dispatch({ type: "retake", kind: missing.kind })}>Add the {missing.shortLabel.toLowerCase()}</button>
                        : <button type="button" className={styles.primary} onClick={onSend} disabled={!sendable}>{grade ? "Grade my card" : `Send ${count} photo${count === 1 ? "" : "s"}`}</button>}
                </div>
            </div>
        </div>
    </div>;
}
