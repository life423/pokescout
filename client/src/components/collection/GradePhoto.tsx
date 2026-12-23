import { useEffect, useRef, useState } from "react";
import { fetchImage } from "../../api";

/** A card's photo: one just taken (a data URL), or a saved one from the server. The server answers only
 * requests carrying the app's marker, which an image tag can't send, so a saved photo is fetched first,
 * once it is near the screen. Until then, or if it can't be loaded, its frame shows empty. */
export function GradePhoto({ src, alt, className }: { src: string | null; alt: string; className?: string }) {
    const saved = !!src && src.startsWith("/api/");
    const frame = useRef<HTMLSpanElement>(null);
    const [loaded, setLoaded] = useState<{ src: string; url: string } | null>(null);
    useEffect(() => {
        if (!saved || !frame.current) return;
        const controller = new AbortController();
        let url: string | undefined;
        const observer = new IntersectionObserver(entries => {
            if (!entries.some(entry => entry.isIntersecting)) return;
            observer.disconnect();
            fetchImage(src, controller.signal).then(image => {
                if (controller.signal.aborted) return;
                url = URL.createObjectURL(image);
                setLoaded({ src, url });
            }).catch(() => {});
        }, { rootMargin: "300px" });
        observer.observe(frame.current);
        return () => { observer.disconnect(); controller.abort(); if (url) URL.revokeObjectURL(url); };
    }, [src, saved]);
    const shown = saved ? loaded?.src === src ? loaded.url : null : src;
    return shown ? <img className={className} src={shown} alt={alt} /> : <span ref={frame} className={className} aria-hidden="true" />;
}
