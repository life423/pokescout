import { useCallback, useEffect, useReducer, useRef } from "react";
import { useBack } from "../../back.ts";
import { captureReducer, initialCapture, resumeCapture, buildBundle, type CaptureState } from "../../../../shared/scanner/capture-session.ts";
import type { CaptureBundle, CapturedShot } from "../../../../shared/scanner/capture-bundle.ts";
import type { CaptureStep, Holder, ShotKind } from "../../../../shared/scanner/capture-plan.ts";
import { bundleId, capturePlatform, referenceFor } from "./frames.ts";
import { gradeWalkthrough, GRADE_SLOTS } from "./grade-order";
import { SetupScreen } from "./SetupScreen.tsx";
import { useCamera } from "./use-camera.ts";
import { Viewfinder } from "./Viewfinder.tsx";
import { ReviewScreen, type GradeReview } from "./ReviewScreen.tsx";
import styles from "./GuidedCapture.module.css";

/**
 * The guided camera: what the card is in, then a photo for each recommended step, then a review.
 * The front and back (or a slab's label) are needed; every other step can be skipped, and Done sends
 * what there is. Checks run on the phone and only ever advise. Hands back a CaptureBundle and
 * makes no network calls.
 */
export function GuidedCapture({ holder = "none", holo = false, startAt, shots, grade, backLast = !!grade, steps, onSend, onCancel, onSkip }: {
    holder?: Holder; holo?: boolean;
    /** Open the camera at this step instead of the holder question (the Grade page's photo guide). */
    startAt?: ShotKind;
    backLast?: boolean;
    /** Photos already taken, kept when opening at a step. */
    shots?: readonly CapturedShot[];
    grade?: GradeReview;
    /** Walk only these steps and hand the photos straight back: the page shows them, so there is no review here. */
    steps?: readonly CaptureStep[];
    onSend: (bundle: CaptureBundle) => void; onCancel: (shots: CaptureState["shots"]) => void;
    /** With `steps`: every one of them was skipped. */
    onSkip?: () => void;
}) {
    const [state, dispatch] = useReducer(captureReducer, undefined, () => {
        if (!startAt) return initialCapture(holder, holo);
        const resumed = resumeCapture({ holder, holo, startAt, shots, at: new Date().toISOString(), reviewAfterFaces: !!grade, replace: grade?.replace, steps });
        // Assign generic upload names before moving the back to the end.
        return backLast ? { ...resumed, plan: gradeWalkthrough(resumed.plan) } : resumed;
    });
    // Started once and shared by every step, so moving between steps doesn't flash or ask again.
    const { camera, retry } = useCamera(state.screen === "shoot");
    const reference = referenceFor(state.shots[state.current === "front" ? "back" : "front"]?.image);
    const dialog = useRef<HTMLDivElement>(null);
    const finished = !!steps && state.screen === "review";
    const handBack = useRef(onCancel);
    handBack.current = shots => onSkip && !Object.keys(shots).length ? onSkip() : onCancel(shots);
    useEffect(() => { if (finished) handBack.current(state.shots); }, [finished, state.shots]);

    // Escape and the close button: from a step, back (keeping every photo); from setup or review, close.
    // Opened at a step with nothing taken yet, back closes too (there is no holder question to return to).
    const back = useCallback(() => {
        if (state.screen !== "shoot" || startAt && !state.reviewed && !Object.keys(state.shots).length) onCancel(state.shots); else dispatch({ type: "back" });
    }, [state.screen, state.reviewed, state.shots, startAt, onCancel]);
    useBack(true, back);
    useEffect(() => {
        const key = (event: KeyboardEvent) => {
            if (event.key === "Escape") { event.preventDefault(); back(); }
            if (event.key !== "Tab" || !dialog.current) return;
            const controls = [...dialog.current.querySelectorAll<HTMLElement>("button:enabled, textarea:enabled, input:enabled, [tabindex='0']")]
                .filter(el => el.tabIndex >= 0 && el.getClientRects().length);
            const first = controls[0], last = controls.at(-1);
            if (document.activeElement === dialog.current || document.activeElement === (event.shiftKey ? first : last)) {
                event.preventDefault();
                (event.shiftKey ? last : first)?.focus();
            }
        };
        window.addEventListener("keydown", key);
        return () => window.removeEventListener("keydown", key);
    }, [back]);
    // Keep the page behind still while the camera is open.
    useEffect(() => {
        const previous = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => { document.body.style.overflow = previous; };
    }, []);
    useEffect(() => { dialog.current?.focus(); }, [state.screen]);

    function send(current: CaptureState) {
        const plan = backLast ? [...current.plan].sort((a, b) => GRADE_SLOTS.indexOf(a.kind) - GRADE_SLOTS.indexOf(b.kind)) : current.plan;
        onSend(buildBundle({ ...current, plan }, { id: bundleId(), at: new Date().toISOString(), platform: capturePlatform() }));
    }

    const label = state.screen === "setup" ? "Set up the photos" : state.screen === "review" ? "Your photos" : "Take a photo";
    return <div className={styles.overlay} role="dialog" aria-modal="true" aria-label={label} ref={dialog} tabIndex={-1}>
        {state.screen === "setup" && <SetupScreen state={state} dispatch={dispatch} onClose={back} />}
        {state.screen === "shoot" && <Viewfinder key={state.current} state={state} dispatch={dispatch} camera={camera} onRetryCamera={retry} reference={reference}
            rejected={grade?.replace} onBack={back} />}
        {state.screen === "review" && !steps && <ReviewScreen state={state} dispatch={dispatch} grade={grade} onClose={back} onSend={() => send(state)} />}
    </div>;
}
