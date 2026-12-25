import type { ReactNode } from "react";
import { capturePlatform } from "./frames.ts";
import type { CameraState } from "./use-camera.ts";
import styles from "./CameraOff.module.css";

/** What the viewfinder shows when the camera didn't open: why, a way to ask for it again, and any other way in (`children`).
 * The button stays put while it asks, so a keyboard or screen reader keeps its place. */
export function CameraOff({ camera, onRetry, instead, children }: {
    camera: Extract<CameraState, { status: "starting" | "unavailable" }>; onRetry: () => void; instead: string; children?: ReactNode;
}) {
    const asking = camera.status === "starting", denied = !asking && camera.reason === "denied";
    return <div className={styles.off}>
        <div className={styles.words} role="status">
            <p className={styles.title}>{asking ? "Starting the camera…" : denied ? camera.again ? "Camera access is still off" : "Camera access is off" : camera.again ? "The camera still couldn't start" : "The camera couldn't start"}</p>
            <p className={styles.text}>{asking ? "If your phone asks, choose Allow." : <>{denied ? `Allow the camera ${capturePlatform() === "android-app" ? "for Pokescout in your phone's settings" : "for this site in your browser"}, then try again.`
                : "Close any other app that's using it, then try again."} {instead}</>}</p>
        </div>
        <button type="button" className={styles.retry} onClick={() => { if (!asking) onRetry(); }} aria-disabled={asking || undefined}>Try the camera again</button>
        {children}
    </div>;
}
