import { useState } from "react";
import { GradePhoto } from "../collection/GradePhoto.tsx";
import { loadPicture } from "../history/load.ts";
import { useNearScreen } from "./useNearScreen.ts";

/** Where a past search's picture is, looked up by the server once `frame` is near the screen. */
export function usePicture(address: string | null) {
    const [found, setFound] = useState<{ address: string; url: string | null } | null>(null);
    const frame = useNearScreen<HTMLSpanElement>(address, (address, signal) => {
        loadPicture(address, signal).then(url => { if (!signal.aborted) setFound({ address, url }); }).catch(() => {});
    });
    return { url: found?.address === address ? found.url : null, frame };
}
/** A small picture beside a choice, from the catalog or from the person's own saved cards. One that doesn't load leaves its space empty. */
export function SavedPhoto({ src, className }: { src: string; className?: string }) {
    const lookedUp = src.startsWith("/api/history/"), { url, frame } = usePicture(lookedUp ? src : null);
    if (src.startsWith("/api/") && !lookedUp) return <GradePhoto src={src} alt="" className={className} />;
    const shown = lookedUp ? url : src;
    return shown ? <img className={className} src={shown} alt="" decoding="async" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; }} /> : <span ref={frame} className={className} aria-hidden="true" />;
}
