import type { Dispatch } from "react";
import { readyToSend, type CaptureAction, type CaptureState } from "../../../../shared/scanner/capture-session.ts";
import { SCAN_ISSUE_TEXT } from "../../../../shared/scanner/quality.ts";
import { CheckIcon, CloseIcon, TipIcon } from "./icons.tsx";
import styles from "./GuidedCapture.module.css";

/** The set before sending. Whatever is here can be sent: tips are advice, skipped steps are fine. */
export function ReviewScreen({ state, dispatch, onClose, onSend }: { state: CaptureState; dispatch: Dispatch<CaptureAction>; onClose: () => void; onSend: () => void }) {
    const count = state.plan.filter(step => state.shots[step.kind]).length;
    // One tip at most, for the first photo the checks would redo; never a list of what's missing.
    const tipStep = state.plan.find(step => { const verdict = state.shots[step.kind]?.quality.verdict; return verdict === "retake" || verdict === "warn"; });
    const tipShot = tipStep ? state.shots[tipStep.kind] : undefined;
    const tipIssue = tipShot ? tipShot.quality.issues[0] ?? tipShot.quality.warnings[0] : undefined;
    const sendable = readyToSend(state);
    // A needed photo still missing (the back, after stepping out early): offer it instead of a dead Send button.
    const missing = sendable ? undefined : state.plan.find(step => step.required && !state.shots[step.kind]);
    return <div className={styles.screen}>
        <header className={styles.top}>
            <button type="button" className={styles.round} onClick={onClose} aria-label="Close camera"><CloseIcon /></button>
            <p className={styles.title}>Your photos</p>
            <span className={styles.spacer} />
        </header>
        <div className={styles.pane}>
            <div className={styles.column}>
                <h2 className={styles.heading}>{count} photo{count === 1 ? "" : "s"} ready</h2>
                <ul className={styles.grid}>
                    {state.plan.map(step => {
                        const shot = state.shots[step.kind], soft = shot && shot.quality.verdict !== "good";
                        return <li key={step.kind}>
                            <button type="button" className={styles.thumb} onClick={() => dispatch({ type: "retake", kind: step.kind })}
                                aria-label={shot ? `Retake the ${step.shortLabel.toLowerCase()} photo` : `Take the ${step.shortLabel.toLowerCase()} photo`}>
                                {shot ? <img src={shot.image.dataUrl} alt="" /> : <span className={styles.empty}>Add</span>}
                                {shot && <span className={styles.badge} data-tip={soft || undefined} aria-hidden="true">{soft ? <TipIcon /> : <CheckIcon />}</span>}
                            </button>
                            <p data-tip={soft || undefined}>{step.shortLabel}</p>
                        </li>;
                    })}
                </ul>
                {tipStep && tipIssue && <p className={styles.tipBox}><strong>Tip for {tipStep.shortLabel.toLowerCase()}:</strong> {SCAN_ISSUE_TEXT[tipIssue]} Retake it if you like.</p>}
                <p className={styles.info}>{missing ? `The ${missing.shortLabel.toLowerCase()} is needed too. Tap any photo to redo it.` : "Tap any photo to redo it. We use whatever you send."}</p>
                <div className={styles.actions}>
                    {tipStep && !missing && <button type="button" className={styles.secondary} onClick={() => dispatch({ type: "retake", kind: tipStep.kind })}>Retake it</button>}
                    {missing ? <button type="button" className={styles.primary} onClick={() => dispatch({ type: "retake", kind: missing.kind })}>Add the {missing.shortLabel.toLowerCase()}</button>
                        : <button type="button" className={styles.primary} onClick={onSend} disabled={!sendable}>Send {count} photo{count === 1 ? "" : "s"}</button>}
                </div>
            </div>
        </div>
    </div>;
}
