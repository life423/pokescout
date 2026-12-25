import { useCallback, useEffect, useReducer, useRef, useState } from "react";
import { useBack } from "../../back.ts";
import { canScanCards, liveCameraAvailable } from "../../photo-capture.ts";
import { captureReducer, initialCapture, resumeCapture, buildBundle, type CaptureState } from "../../../../shared/scanner/capture-session.ts";
import type { CaptureBundle, CapturedShot } from "../../../../shared/scanner/capture-bundle.ts";
import type { CaptureStep, Holder, ShotKind } from "../../../../shared/scanner/capture-plan.ts";
import { bundleId, capturePlatform, referenceFor } from "./frames.ts";
import { SetupScreen } from "./SetupScreen.tsx";
import { Viewfinder } from "./Viewfinder.tsx";
import { ReviewScreen, type GradeReview } from "./ReviewScreen.tsx";
import styles from "./GuidedCapture.module.css";

/** The live camera, started once and shared by every step so moving between steps doesn't flash or re-ask. */
export type CameraState = { status: "off" } | { status: "starting" } | { status: "live"; stream: MediaStream } | { status: "unavailable"; reason: string };

function useCamera(wanted: boolean): CameraState {
    const [camera, setCamera] = useState<CameraState>({ status: "off" });
    useEffect(() => {
        if (!wanted) { setCamera({ status: "off" }); return; }
        // Desktop browsers and insecure pages get the file picker instead; nothing in here ever opens a browser.
        if (!liveCameraAvailable() || !canScanCards()) { setCamera({ status: "unavailable", reason: "file" }); return; }
        let stream: MediaStream | null = null, cancelled = false;
        setCamera({ status: "starting" });
        navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } } })
            .then(media => {
                if (cancelled) { media.getTracks().forEach(track => track.stop()); return; }
                stream = media;
                setCamera({ status: "live", stream: media });
            })
            .catch(reason => setCamera({ status: "unavailable", reason: reason?.name === "NotAllowedError" ? "denied" : "failed" }));
        return () => { cancelled = true; stream?.getTracks().forEach(track => track.stop()); };
    }, [wanted]);
    return camera;
}

/**
 * The guided camera: what the card is in, then a photo for each recommended step, then a review.
 * The front and back (or a slab's label) are needed; every other step can be skipped, and Done sends
 * what there is. Checks run on the phone and only ever advise. Hands back a CaptureBundle and
 * makes no network calls.
 */
export function GuidedCapture({ holder = "none", holo = false, startAt, shots, grade, steps, onSend, onCancel }: {
    holder?: Holder; holo?: boolean;
    /** Open the camera at this step instead of the holder question (the Grade page's photo guide). */
    startAt?: ShotKind;
    /** Photos already taken, kept when opening at a step. */
    shots?: readonly CapturedShot[];
    grade?: GradeReview;
    /** Walk only these steps and hand the photos straight back: the page shows them, so there is no review here. */
    steps?: readonly CaptureStep[];
    onSend: (bundle: CaptureBundle) => void; onCancel: (shots: CaptureState["shots"]) => void;
}) {
    const [state, dispatch] = useReducer(captureReducer, undefined, () => startAt
        ? resumeCapture({ holder, holo, startAt, shots, at: new Date().toISOString(), reviewAfterFaces: !!grade, replace: grade?.replace, steps }) : initialCapture(holder, holo));
    const camera = useCamera(state.screen === "shoot");
    const reference = referenceFor(state.shots[state.current === "front" ? "back" : "front"]?.image);
    const dialog = useRef<HTMLDivElement>(null);
    const finished = !!steps && state.screen === "review";
    const handBack = useRef(onCancel);
    handBack.current = onCancel;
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
        onSend(buildBundle(current, { id: bundleId(), at: new Date().toISOString(), platform: capturePlatform() }));
    }

    const label = state.screen === "setup" ? "Set up the photos" : state.screen === "review" ? "Your photos" : "Take a photo";
    return <div className={styles.overlay} role="dialog" aria-modal="true" aria-label={label} ref={dialog} tabIndex={-1}>
        {state.screen === "setup" && <SetupScreen state={state} dispatch={dispatch} onClose={back} />}
        {state.screen === "shoot" && <Viewfinder key={state.current} state={state} dispatch={dispatch} camera={camera} reference={reference}
            rejected={grade?.replace} onBack={back} />}
        {state.screen === "review" && !steps && <ReviewScreen state={state} dispatch={dispatch} grade={grade} onClose={back} onSend={() => send(state)} />}
    </div>;
}
