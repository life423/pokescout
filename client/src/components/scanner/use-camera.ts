import { useCallback, useEffect, useState } from "react";
import { canScanCards, liveCameraAvailable } from "../../photo-capture.ts";

/** The live camera. "unavailable" says why: "file" is a device that picks files instead, "denied" a refused camera,
 * "failed" anything else, like another app holding it. `again` marks an answer that came from asking a second time. */
export type CameraState = { status: "off" } | { status: "starting"; again: boolean } | { status: "live"; stream: MediaStream }
    | { status: "unavailable"; reason: "file" | "denied" | "failed"; again: boolean };

/** Starts the back camera while `wanted`, and stops it after. `retry` asks for it again: a refusal is an answer to one
 * request, so a camera allowed since then only opens when the page asks once more. */
export function useCamera(wanted: boolean): { camera: CameraState; retry: () => void } {
    const [camera, setCamera] = useState<CameraState>({ status: "off" });
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        if (!wanted) { setCamera({ status: "off" }); return; }
        const again = attempt > 0;
        // Desktop browsers and insecure pages get the file picker instead; nothing in here ever opens a browser.
        if (!liveCameraAvailable() || !canScanCards()) { setCamera({ status: "unavailable", reason: "file", again }); return; }
        let stream: MediaStream | null = null, cancelled = false;
        setCamera({ status: "starting", again });
        navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 3840 }, height: { ideal: 2160 } } })
            .then(media => {
                if (cancelled) { media.getTracks().forEach(track => track.stop()); return; }
                stream = media;
                setCamera({ status: "live", stream: media });
            })
            .catch(reason => { if (!cancelled) setCamera({ status: "unavailable", reason: reason?.name === "NotAllowedError" ? "denied" : "failed", again }); });
        return () => { cancelled = true; stream?.getTracks().forEach(track => track.stop()); };
    }, [wanted, attempt]);
    const retry = useCallback(() => setAttempt(count => count + 1), []);
    return { camera, retry };
}
