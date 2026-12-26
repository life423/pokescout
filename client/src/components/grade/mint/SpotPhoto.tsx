import { useEffect, useRef, useState } from "react";
import type { MintLook } from "../../../../../shared/mint-check.ts";
import styles from "./MintCheck.module.css";

/** The person's own photo, moving in from the whole card to the spot in question. Tapping it goes out and back in. */
export function SpotPhoto({ src, look }: { src: string; look: MintLook }) {
    const [close, setClose] = useState(false);
    const frame = useRef<HTMLButtonElement>(null), picture = useRef<HTMLImageElement>(null);
    const [size, setSize] = useState({ width: 0, height: 0, natural: 0 });
    useEffect(() => {
        const element = frame.current;
        if (!element) return;
        const measure = () => setSize(before => ({ ...before, width: element.clientWidth, height: element.clientHeight }));
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    useEffect(() => {
        setClose(false);
        const timer = window.setTimeout(() => setClose(true), 450);
        return () => window.clearTimeout(timer);
    }, [look.id]);
    const { width, height, natural } = size;
    // The whole photo covers the frame; zooming keeps the spot in the middle without showing past the photo's edge.
    const ready = width > 0 && natural > 0, fullWidth = Math.max(width, height * natural), fullHeight = fullWidth / (natural || 1);
    const zoom = close ? look.zoom : 1;
    const shift = (at: number, full: number, view: number) => Math.min(0, Math.max(view - full * zoom, view / 2 - at * full * zoom));
    const x = shift(look.at.x, fullWidth, width), y = shift(look.at.y, fullHeight, height);
    const ring = { left: x + look.at.x * fullWidth * zoom, top: y + look.at.y * fullHeight * zoom };
    return <button type="button" className={styles.photo} ref={frame} onClick={() => setClose(value => !value)}
        aria-label={`${look.place}. ${close ? "Show the whole card" : "Zoom in on the spot"}`}>
        <img ref={picture} src={src} alt="" onLoad={event => { const { naturalWidth, naturalHeight } = event.currentTarget; setSize(before => ({ ...before, natural: naturalWidth / naturalHeight })); }}
            style={ready ? { width: fullWidth, height: fullHeight, transform: `translate(${x}px, ${y}px) scale(${zoom})` } : { opacity: 0 }} />
        {ready && look.frame !== "card" && <span className={styles.ring} data-close={close || undefined} style={{ transform: `translate(${ring.left}px, ${ring.top}px)` }} aria-hidden="true"><i /></span>}
        <span className={styles.zoomHint} aria-hidden="true">{close ? "Whole card" : "Zoom in"}</span>
    </button>;
}
