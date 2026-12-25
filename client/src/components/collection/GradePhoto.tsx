import { useEffect, useState } from "react";
import { fetchImage } from "../../api";
import { useNearScreen } from "../common/useNearScreen.ts";

/** A card's photo: one just taken (a data URL), or a saved one from the server. The server answers only
 * requests carrying the app's marker, which an image tag can't send, so a saved photo is fetched first,
 * once it is near the screen. Until then, or if it can't be loaded, its frame shows empty. */
export function GradePhoto({ src, alt, className }: { src: string | null; alt: string; className?: string }) {
    const saved = !!src && src.startsWith("/api/");
    const [loaded, setLoaded] = useState<{ src: string; url: string } | null>(null);
    const frame = useNearScreen<HTMLSpanElement>(saved ? src : null, (src, signal) => {
        fetchImage(src, signal).then(image => { if (!signal.aborted) setLoaded({ src, url: URL.createObjectURL(image) }); }).catch(() => {});
    });
    useEffect(() => () => { if (loaded) URL.revokeObjectURL(loaded.url); }, [loaded]);
    const shown = saved ? loaded?.src === src ? loaded.url : null : src;
    return shown ? <img className={className} src={shown} alt={alt} /> : <span ref={frame} className={className} aria-hidden="true" />;
}
