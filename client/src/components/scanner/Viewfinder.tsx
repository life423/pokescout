import { useEffect, useRef, useState, type Dispatch } from "react";
import { imageFiles } from "../../photo-capture.ts";
import { canFinishEarly, repeatsOtherFace, stepIndex, type CaptureAction, type CaptureState } from "../../../../shared/scanner/capture-session.ts";
import type { CapturedShot } from "../../../../shared/scanner/capture-bundle.ts";
import { isLamp, type ShotKind } from "../../../../shared/scanner/capture-plan.ts";
import { likelySamePrint } from "../../../../shared/scanner/face-match.ts";
import { cardEdges, handShift, sameSide, SIDES } from "../../../../shared/scanner/card-edges.ts";
import { assessShot, faceChange, issueText, SMALL_FLAWS, type LumaFrame, type QualityReport } from "../../../../shared/scanner/quality.ts";
import { CameraOff } from "./CameraOff.tsx";
import type { CameraState } from "./use-camera.ts";
import { capturePlatform, CORNER_TRANSFORM, guideRect, INSET, lumaOf, stillFromFile, stillFromVideo, videoCropFor, type Still } from "./frames.ts";
import { BackIcon, CheckIcon, TipIcon } from "./icons.tsx";
import { BLANK_POSTER } from "./video-poster.ts";
import styles from "./GuidedCapture.module.css";

/** Live checks about six times a second. Three good reads (about half a second) take the photo. A hand always drifts, so
 * the picture may slide a pixel and a half between reads, about .7 mm, and one jolt only costs a read instead of all of them. */
const TICK_MS = 170, STEADY_TICKS = 3, DRIFT_LIMIT = 1.5, SAME_FACE_LIMIT = 7;
/** A little glare doesn't spoil a photo. Give the person this many reads to move it off the card, then take it. */
const PATIENT_TICKS = 12;
/** Nothing stands in the way of a photo, except perhaps a flaw it can live with. */
const usable = (report: QualityReport) => !report.issues.length && report.warnings.every(issue => SMALL_FLAWS.includes(issue));
/** Some shine never shows to the camera. After this long the tilt step stops asking for it. */
const SHINE_WAIT_MS = 8000;

type Chip = { ok: boolean; text: string };
/** What the chips under the guide say about the live picture. Advice only: the shutter always works. */
function chipsFor(report: QualityReport | null, kind: ShotKind, waited: boolean, moving = false): Chip[] {
    if (!report) return [];
    if (report.warnings.includes("corner-missing")) return [{ ok: false, text: "Check the corner" }];
    const has = (issue: string) => report.issues.includes(issue as never) || report.warnings.includes(issue as never);
    const chips: Chip[] = [];
    if (report.metrics.sidesFound !== null) chips.push(has("off-frame") || has("partly-off-frame") ? { ok: false, text: "Fit it in the guide" } : { ok: true, text: "In the frame" });
    if (has("too-dark")) chips.push({ ok: false, text: "Too dark" });
    else chips.push(has("blurry") || has("label-unreadable") || moving ? { ok: false, text: "Hold steady" } : { ok: true, text: kind === "slab-label" ? "Sharp enough to read" : "Sharp" });
    if (kind === "tilt") {
        // Without the front photo to compare with, nothing can be said about the shine.
        if (report.metrics.shineChange === null) return chips;
        if (!has("shine-unchanged")) chips.push({ ok: true, text: "Foil is shining" });
        else if (!waited) chips.push({ ok: false, text: "No shine yet" });
    } else if (!isLamp(kind)) chips.push(has("glare") || has("glare-on-holder") ? { ok: false, text: has("glare-on-holder") ? "Glare on the plastic" : "Glare" } : { ok: true, text: "No glare" });
    return chips;
}

export function Viewfinder({ state, dispatch, camera, onRetryCamera, reference, rejected, onBack }: {
    state: CaptureState; dispatch: Dispatch<CaptureAction>; camera: CameraState; onRetryCamera: () => void; reference: LumaFrame | null;
    rejected?: CapturedShot; onBack: () => void;
}) {
    const index = stepIndex(state), step = state.plan[index]!;
    const video = useRef<HTMLVideoElement>(null), box = useRef<HTMLDivElement>(null), file = useRef<HTMLInputElement>(null), shutter = useRef<HTMLButtonElement>(null);
    const [size, setSize] = useState({ width: 0, height: 0 }), [ready, setReady] = useState(false), [flash, setFlash] = useState(false), [playing, setPlaying] = useState(false);
    const [live, setLive] = useState<QualityReport | null>(null), [error, setError] = useState<string | null>(null), [dragging, setDragging] = useState(false);
    const [moving, setMoving] = useState(false), [missing, setMissing] = useState<typeof SIDES[number] | null>(null);
    const taken = useRef(false), picking = useRef(false);
    const other = step.kind === "back" ? state.shots.front : step.kind === "front" ? state.shots.back : undefined;
    const auto = step.autoCapture && !state.shots[step.kind] && (!other || !!reference && other.source !== "file");
    const [sameFace, setSameFace] = useState<boolean | null>(!!other && auto);
    const matchesOther = (frame: LumaFrame) => {
        if (!auto || !other || !reference) return false;
        // Lined up by the card's own edges first: that holds however each photo was framed.
        const lined = sameSide(reference, frame, INSET);
        if (lined !== null) return lined;
        const difference = faceChange(reference, frame);
        return difference === null ? null : difference < SAME_FACE_LIMIT || likelySamePrint(reference, frame);
    };
    const live_ = camera.status === "live";
    const tilting = step.kind === "tilt" && !step.unassigned, [waited, setWaited] = useState(false);
    useEffect(() => {
        if (!tilting || !live_ || !ready) return;
        const timer = window.setTimeout(() => setWaited(true), SHINE_WAIT_MS);
        return () => window.clearTimeout(timer);
    }, [tilting, live_, ready]);
    const context = { kind: step.unassigned ? "front" as const : step.kind, holder: state.holder, inset: step.guide === "corner" ? undefined : INSET,
        reference: step.kind === "tilt" ? reference : null, checkFraming: !step.unassigned };

    useEffect(() => {
        const element = video.current;
        if (!element || camera.status !== "live") return;
        if (element.srcObject !== camera.stream) element.srcObject = camera.stream;
        void element.play().catch(() => {});
    }, [camera]);
    useEffect(() => {
        const element = box.current;
        if (!element) return;
        const observer = new ResizeObserver(([entry]) => setSize({ width: entry!.contentRect.width, height: entry!.contentRect.height }));
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        const button = shutter.current;
        if (!ready || !button) return;
        // Camera metadata may arrive after the user has already focused a control.
        const active = document.activeElement;
        if (active === document.body || active === button.closest('[role="dialog"]')) button.focus({ preventScroll: true });
    }, [ready]);
    useEffect(() => {
        const input = file.current;
        const cancelled = () => { picking.current = false; };
        input?.addEventListener("cancel", cancelled);
        return () => input?.removeEventListener("cancel", cancelled);
    }, []);

    function keep(still: Still, source: CapturedShot["source"]) {
        if (taken.current) return;
        if (!still.luma) { setError("This photo couldn't be checked. Try another photo."); return; }
        if (rejected?.kind === step.kind && rejected.image.dataUrl === still.image.dataUrl) {
            setError("That's the same photo. Take a new one or choose a different photo.");
            return;
        }
        if (repeatsOtherFace(state.shots, step.kind, still.image.dataUrl) || other && reference && likelySamePrint(reference, still.luma)) {
            setError(`That matches the other side. Turn the card over and capture the ${step.kind}.`);
            return;
        }
        const quality = assessShot(still.luma, { ...context, checkFraming: source !== "file" && !step.unassigned });
        if (source === "camera-auto" && (!usable(quality) || matchesOther(still.luma) !== false)) return;
        taken.current = true;
        if (source === "camera-auto") navigator.vibrate?.(30);
        dispatch({ type: "take", shot: { kind: step.kind, unassigned: step.unassigned, image: still.image, source,
            capturedAt: new Date().toISOString(), retakes: rejected?.kind === step.kind ? rejected.retakes + 1 : 0, quality } });
    }
    function capture(source: "camera" | "camera-auto") {
        const element = video.current;
        if (!element?.videoWidth || !size.width || taken.current || picking.current) return;
        setFlash(true);
        window.setTimeout(() => setFlash(false), 220);
        try { keep(stillFromVideo(element, videoCropFor(element.videoWidth, element.videoHeight, size.width, size.height, step.guide)), source); }
        catch (reason) { taken.current = false; setError(reason instanceof Error ? reason.message : "That photo couldn't be taken."); }
    }
    async function pick(files: File[]) {
        const chosen = files[0];
        if (!chosen || taken.current) { picking.current = false; return; }
        picking.current = true;
        setError(null);
        try { keep(await stillFromFile(chosen), "file"); }
        catch (reason) { setError(reason instanceof Error ? reason.message : "That photo couldn't be opened."); }
        finally { picking.current = false; }
    }
    /** Opens the phone's photo library, or its camera app when asked to take one: `capture` skips the library. */
    function chooseFile(from: "library" | "camera-app") {
        const input = file.current;
        if (!input) return;
        if (from === "camera-app") input.setAttribute("capture", "environment"); else input.removeAttribute("capture");
        picking.current = true;
        input.click();
    }

    // The live checks, and auto-capture for the steps that take themselves.
    useEffect(() => {
        if (!live_ || !ready || !size.width) return;
        const canvas = document.createElement("canvas");
        let previous: LumaFrame | null = null, streak = 0, reads = 0, lastTime = -1;
        const timer = window.setInterval(() => {
            const element = video.current;
            if (!element?.videoWidth || taken.current || picking.current || element.currentTime === lastTime) {
                // A slow phone can show the same frame twice: that says nothing, so it costs nothing.
                if (taken.current || picking.current) { streak = 0; previous = null; }
                return;
            }
            lastTime = element.currentTime;
            const luma = lumaOf(element, videoCropFor(element.videoWidth, element.videoHeight, size.width, size.height, step.guide), canvas);
            if (!luma) { streak = 0; previous = null; return; }
            const report = assessShot(luma, context);
            const shift = previous && handShift(previous, luma), still = shift !== null && shift <= DRIFT_LIMIT;
            previous = luma;
            setLive(report);
            // Search for a shifted copy only on steady frames, off the moving preview.
            const unchanged = still ? matchesOther(luma) : null;
            if (still) setSameFace(unchanged);
            const ready = auto && usable(report);
            setMoving(ready && shift !== null && !still);
            setMissing(auto && report.metrics.sidesFound === 3 ? SIDES.find(side => !cardEdges(luma, INSET)[side]) ?? null : null);
            if (!ready || still && unchanged !== false) streak = reads = 0;
            else { reads++; streak = still ? streak + 1 : Math.max(0, streak - 1); }
            if (still && streak >= STEADY_TICKS && (report.verdict === "good" || reads >= PATIENT_TICKS)) { streak = reads = 0; capture("camera-auto"); }
        }, TICK_MS);
        return () => window.clearInterval(timer);
        // context is rebuilt each render from the same step; the loop restarts only when these change.
    }, [live_, ready, size.width, size.height, step.kind, reference]);

    const rect = guideRect(size.width, size.height, step.guide);
    const chips = live_ ? chipsFor(live, context.kind, waited, moving) : [];
    const firstProblem = live?.issues[0] ?? live?.warnings[0];
    const tip = error ?? (sameFace ? `Turn the card over to show the ${step.kind}.` :
        tilting && waited && firstProblem === "shine-unchanged" ? "Can't get it to shine? Take the photo anyway." :
        live_ && missing && firstProblem === "partly-off-frame" ? `Can't see the card's ${missing} edge. Center it, or use a plain table.` :
        live_ && firstProblem ? issueText(context.kind, firstProblem) :
        moving ? "Hold still for a moment." :
            (!auto || sameFace === null) && step.autoCapture ? `Check the ${step.shortLabel.toLowerCase()} is showing and tap the shutter.` : step.tip);
    const skipToBack = state.reviewAfterFaces && !state.reviewed && state.shots.front && !state.shots.back &&
        !step.required && !state.plan.some(item => item.required && !state.shots[item.kind] && item.kind !== "back");
    const locked = auto && sameFace === false && !!live && usable(live);
    const unavailable = camera.status === "unavailable";
    const fileOnly = unavailable && camera.reason === "file";
    // Android won't open the camera app either while Pokescout's camera access is refused, so there it's only offered for other failures.
    const cameraApp = capturePlatform() !== "android-app" || unavailable && camera.reason === "failed";
    const cameraOff = unavailable && !fileOnly || camera.status === "starting" && camera.again ? camera : null;

    return <div className={styles.screen}>
        <header className={styles.top}>
            <button type="button" className={styles.round} onClick={onBack} aria-label={state.reviewed ? "Back to your photos" : "Back"}><BackIcon /></button>
            <p className={styles.title} aria-live="polite">{step.title}{state.plan.length > 1 && ` · ${index + 1} of ${state.plan.length}`}</p>
            {canFinishEarly(state) ? <button type="button" className={styles.done} onClick={() => dispatch({ type: "finish" })}>Done</button> : skipToBack ?
                <button type="button" className={styles.toBack} onClick={() => {
                    for (const item of state.plan) if (!item.required && !state.shots[item.kind] && !state.skipped.includes(item.kind)) dispatch({ type: "skip" });
                }}>Skip to back</button> : <span className={styles.spacer} />}
        </header>
        {state.plan.length > 1 && <ol className={styles.rail} aria-label="Progress">
            {state.plan.map((item, at) => {
                const status = state.shots[item.kind] ? "done" : state.skipped.includes(item.kind) ? "skipped" : at === index ? "current" : "todo";
                return <li key={item.kind} data-status={status}><span className={styles.srOnly}>{item.shortLabel}: {status === "todo" ? "not yet" : status}</span></li>;
            })}
        </ol>}
        <div className={styles.viewfinder} ref={box} data-dragging={dragging || undefined}
            onDragOver={event => { event.preventDefault(); setDragging(true); }} onDragLeave={() => setDragging(false)}
            onDrop={event => { event.preventDefault(); setDragging(false); void pick(imageFiles(event.dataTransfer.files)); }}>
            {live_ && <video ref={video} className={styles.video} poster={BLANK_POSTER} data-playing={playing || undefined} playsInline muted autoPlay
                onLoadedMetadata={() => setReady(true)} onPlaying={() => setPlaying(true)} aria-hidden="true" />}
            {live_ && rect && !step.unassigned && <div className={styles.guide} data-guide={step.guide} data-locked={locked || undefined} style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}>
                <span data-corner="tl" /><span data-corner="tr" /><span data-corner="bl" /><span data-corner="br" />
            </div>}
            {live_ && step.guide === "corner" && !step.unassigned && <>
                <div className={styles.bracket} style={{ transform: CORNER_TRANSFORM[step.corner!] }} aria-hidden="true" />
                <div className={styles.mini} data-grade={state.reviewAfterFaces || undefined} data-corner={step.corner} aria-hidden="true"><i /></div>
            </>}
            {flash && <div className={styles.flash} />}
            {camera.status === "starting" && !camera.again && <div className={styles.fallback}><p>Starting the camera…</p></div>}
            {fileOnly && <div className={styles.fallback}>
                <p className={styles.fallbackTitle}>Add a photo of the {step.title.toLowerCase()}</p>
                <p className={styles.muted}>Choose one from this device, or drop it here.</p>
                <button type="button" className={styles.primary} onClick={() => chooseFile("library")}>Choose a photo</button>
            </div>}
            {cameraOff && <CameraOff camera={cameraOff} onRetry={onRetryCamera} instead={cameraApp ? "Or take the photo with your camera app." : "Or upload a photo."}>
                {cameraApp && <button type="button" className={`${styles.secondary} ${styles.cameraApp}`} onClick={() => chooseFile("camera-app")}>Use my camera app</button>}
            </CameraOff>}
            {chips.length > 0 && <ul className={styles.chips} aria-hidden="true">
                {chips.map(chip => <li key={chip.text} data-ok={chip.ok || undefined}>{chip.ok ? <CheckIcon /> : <TipIcon />}{chip.text}</li>)}
            </ul>}
        </div>
        <p className={styles.tip} role="status">{(unavailable || cameraOff) && !error ? "" : tip}</p>
        {step.kind === "slab-label" && <div className={styles.certRow}>
            <label htmlFor="scanner-cert">Cert number (optional)</label>
            <input id="scanner-cert" inputMode="numeric" autoComplete="off" placeholder="Type it, or we read it from the photo" value={state.certText}
                onChange={event => dispatch({ type: "cert", text: event.target.value })} />
        </div>}
        <div className={styles.controls}>
            <button type="button" className={styles.quiet} onClick={() => chooseFile("library")}>Upload</button>
            {unavailable || cameraOff ? <span className={styles.shutterSpace} /> : <button type="button" ref={shutter} className={styles.shutter} onClick={() => capture("camera")} disabled={!live_ || !ready}
                aria-label={step.autoCapture ? `Take the ${step.shortLabel.toLowerCase()} photo now` : `Take the ${step.shortLabel.toLowerCase()} photo`}><span /></button>}
            {step.required ? <span className={styles.spacer} /> : <button type="button" className={styles.quiet} onClick={() => dispatch({ type: "skip" })}>{state.shots[step.kind] ? "Keep photo" : "Skip"}</button>}
        </div>
        {/* The phone's own library or camera app, inside the app. It never opens a browser. */}
        <input ref={file} type="file" accept="image/*" className={styles.srOnly} tabIndex={-1} aria-hidden="true"
            onChange={event => { void pick(imageFiles(event.target.files)); event.target.value = ""; }} />
    </div>;
}
