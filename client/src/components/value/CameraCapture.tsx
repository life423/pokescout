import { useEffect, useRef, useState } from "react";
import { useBack } from "../../back.ts";
import { checkFrame, sampleFrame, toPhoto, videoCrop, guideRect, type CardPhoto, type FrameCheck } from "../../photo-capture.ts";
import { BLANK_POSTER } from "../scanner/video-poster.ts";
import styles from "./CameraCapture.module.css";

const TIPS = ["Fill the guide with the card", "Lay it flat on a plain surface", "Tilt away from lights to lose glare", "Use bright, even light"];
const CLOSE_UP_TIPS = ["Get close to a corner, edge or mark", "Tap the screen to focus", "Hold steady, with light from the side", "Keep glare off the spot you're showing"];
const LABELS = { front: "Front of card", back: "Back of card", "close-up": "Close-up" } as const;

/** A full-screen live viewfinder. For the front and back a card-shaped guide shows where the card goes and
 * the shot is cropped to it; a close-up keeps the whole frame. */
/** With `auto`, the shot takes itself once the card sits in the guide, sharp and still (checked on the phone, no AI); the shutter stays as a fallback. */
export function CameraCapture({ side, onCapture, onCancel, onUpload, auto = false, title }: {
    side: "front" | "back" | "close-up"; onCapture: (photo: CardPhoto) => void; onCancel: () => void; onUpload: () => void; auto?: boolean; title?: string;
}) {
    const closeUp = side === "close-up", tips = closeUp ? CLOSE_UP_TIPS : TIPS;
    const video = useRef<HTMLVideoElement>(null), box = useRef<HTMLDivElement>(null), shutter = useRef<HTMLButtonElement>(null);
    const [ready, setReady] = useState(false), [error, setError] = useState<string | null>(null), [tip, setTip] = useState(0);
    const [size, setSize] = useState({ width: 0, height: 0 }), [flash, setFlash] = useState(false), [playing, setPlaying] = useState(false);

    useEffect(() => {
        let stream: MediaStream | null = null, cancelled = false;
        navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } } })
            .then(media => {
                if (cancelled) { media.getTracks().forEach(track => track.stop()); return; }
                stream = media;
                if (video.current) { video.current.srcObject = media; void video.current.play().catch(() => {}); }
            })
            .catch(reason => setError(reason?.name === "NotAllowedError"
                ? "Camera access is off. Allow the camera for this site, or upload a photo instead."
                : "The camera couldn't start. Upload a photo instead."));
        return () => { cancelled = true; stream?.getTracks().forEach(track => track.stop()); };
    }, []);
    useEffect(() => {
        const element = box.current;
        if (!element) return;
        const observer = new ResizeObserver(([entry]) => setSize({ width: entry.contentRect.width, height: entry.contentRect.height }));
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        const timer = setInterval(() => setTip(index => (index + 1) % tips.length), 3200);
        return () => clearInterval(timer);
    }, [tips.length]);
    useBack(true, onCancel);
    useEffect(() => {
        const key = (event: KeyboardEvent) => { if (event.key === "Escape") onCancel(); };
        window.addEventListener("keydown", key);
        return () => window.removeEventListener("keydown", key);
    }, [onCancel]);
    useEffect(() => { if (ready) shutter.current?.focus(); }, [ready]);
    const [seen, setSeen] = useState<FrameCheck | null>(null);
    const taken = useRef(false);
    useEffect(() => {
        if (!auto || !ready || error || closeUp || !size.width) return;
        const canvas = document.createElement("canvas");
        let previous: Float32Array | null = null, streak = 0;
        const timer = setInterval(() => {
            const element = video.current;
            if (!element?.videoWidth || taken.current) return;
            const grey = sampleFrame(element, videoCrop(element.videoWidth, element.videoHeight, size.width, size.height), canvas);
            if (!grey) return;
            const check = checkFrame(grey, 96, 134, previous);
            previous = grey;
            streak = check.ready ? streak + 1 : 0;
            setSeen(check);
            // Three steady reads in a row (about half a second) before taking it.
            if (streak >= 3) { navigator.vibrate?.(30); capture(); }
        }, 170);
        return () => clearInterval(timer);
    }, [auto, ready, error, closeUp, size.width, size.height]);

    function capture() {
        const element = video.current;
        // One shot per opening: the auto-capture tick and the shutter can't both send a photo.
        if (!element || !element.videoWidth || !size.width || taken.current) return;
        const crop = closeUp ? { sx: 0, sy: 0, sw: element.videoWidth, sh: element.videoHeight } : videoCrop(element.videoWidth, element.videoHeight, size.width, size.height);
        setFlash(true);
        setTimeout(() => setFlash(false), 220);
        try { const photo = toPhoto(element, crop.sx, crop.sy, crop.sw, crop.sh); taken.current = true; onCapture(photo); }
        catch (reason) { setError(reason instanceof Error ? reason.message : "That photo couldn't be taken."); }
    }

    const guide = guideRect(size.width, size.height);
    const autoTip = !auto || !seen ? null : seen.sides < 3 ? "Fit the card inside the guide" : !seen.bright ? "Find brighter light" : !seen.sharp ? "Hold steady to focus" : "Hold still…";
    const locked = auto && !!seen && seen.sides === 4 && seen.sharp && seen.bright;
    return <div className={styles.overlay} role="dialog" aria-modal="true" aria-label={title ?? (closeUp ? "Take a close-up of the card" : `Photograph the ${side} of the card`)}>
        <div className={styles.viewfinder} ref={box}>
            <video ref={video} className={styles.video} poster={BLANK_POSTER} data-playing={playing || undefined} playsInline muted autoPlay
                onLoadedMetadata={() => setReady(true)} onPlaying={() => setPlaying(true)} aria-hidden="true" />
            {size.width > 0 && !closeUp && <div className={styles.guide} style={{ left: guide.x, top: guide.y, width: guide.width, height: guide.height }} data-ready={ready || undefined} data-locked={locked || undefined}>
                <span className={styles.corner} data-corner="tl" /><span className={styles.corner} data-corner="tr" />
                <span className={styles.corner} data-corner="bl" /><span className={styles.corner} data-corner="br" />
            </div>}
            {flash && <div className={styles.flash} />}
            <div className={styles.top}>
                <button type="button" className={styles.close} onClick={onCancel} aria-label="Close camera">
                    <svg width="20" height="20" viewBox="0 0 20 20" aria-hidden="true"><path d="M5 5l10 10M15 5L5 15" /></svg>
                </button>
                <p className={styles.side}>{title ?? LABELS[side]}</p>
                <span className={styles.spacer} />
            </div>
            <p className={styles.tip} aria-live="polite" key={tip}>{error ?? autoTip ?? tips[tip]}</p>
        </div>
        <div className={styles.controls}>
            <button type="button" className={styles.upload} onClick={onUpload}>Upload</button>
            <button type="button" ref={shutter} className={styles.shutter} onClick={capture} disabled={!ready || !!error} aria-label={auto ? "Take photo now" : "Take photo"}><span /></button>
            <span className={styles.spacer} />
        </div>
    </div>;
}
