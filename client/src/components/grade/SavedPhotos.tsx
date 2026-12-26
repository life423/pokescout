import { useEffect, useId, useRef, useState } from "react";
import type { PhotoRole } from "../../../../shared/photo-grade.ts";
import { useBack } from "../../back.ts";
import { GradePhoto } from "../collection/GradePhoto";
import styles from "./PhotoGrader.module.css";

/** A saved grade's photo, which opens all the photos it was graded from at full size. */
export function SavedPhotos({ id, photos, thumbnail, title }: { id: string; photos: PhotoRole[]; thumbnail: string | null; title: string }) {
    const [at, setAt] = useState<number | null>(null), [large, setLarge] = useState(false);
    const opener = useRef<HTMLButtonElement>(null), dialog = useRef<HTMLDialogElement>(null), view = useRef<HTMLDivElement>(null), heading = useId(), open = at !== null;
    const source = (index: number) => `/api/my-grades/${id}/photos/${index + 1}`;
    const closeUps = photos.filter(role => role === "close-up").length;
    const name = (index: number) => photos[index] !== "close-up" ? photos[index] === "front" ? "Front" : "Back"
        : closeUps === 1 ? "Close-up" : `Close-up ${photos.slice(0, index + 1).filter(role => role === "close-up").length}`;
    useBack(open, () => setAt(null));
    useEffect(() => {
        if (!open) return;
        const element = dialog.current!, overflow = document.body.style.overflow;
        element.showModal();
        document.body.style.overflow = "hidden";
        return () => { element.close(); document.body.style.overflow = overflow; opener.current?.focus({ preventScroll: true }); };
    }, [open]);
    // Zooming in starts at the middle of the photo.
    useEffect(() => { const box = view.current; if (box && large) box.scrollTo((box.scrollWidth - box.clientWidth) / 2, (box.scrollHeight - box.clientHeight) / 2); }, [large, at]);
    return <>
        <button ref={opener} type="button" className={styles.savedPhotos} aria-haspopup="dialog" onClick={() => { setLarge(false); setAt(0); }}>
            <GradePhoto className={styles.heroPhoto} src={thumbnail ?? source(0)} alt="Your card" />
            {photos.length === 1 ? "See the photo" : `See ${photos.length} photos`}
        </button>
        {at !== null && <dialog ref={dialog} className={styles.viewer} aria-labelledby={heading} onCancel={event => { event.preventDefault(); setAt(null); }}
            onKeyDown={event => {
                const step = event.key === "ArrowRight" ? 1 : event.key === "ArrowLeft" ? -1 : 0;
                if (step && !large && photos[at + step]) { event.preventDefault(); setAt(at + step); }
            }}>
            <div className={styles.viewerLayout}>
                <div className={styles.viewerHead}><h2 id={heading}>{title}</h2><button type="button" className={styles.quiet} autoFocus onClick={() => setAt(null)}>Close</button></div>
                <div ref={view} className={styles.viewerPhoto}>
                    <button type="button" data-large={large || undefined} aria-label={large ? "Show the whole photo" : "Zoom in"} onClick={() => setLarge(!large)}><GradePhoto key={at} src={source(at)} alt={name(at)} /></button>
                </div>
                {photos.length > 1 && <div className={styles.viewerFoot} role="group" aria-label="Photos">{photos.map((_, index) =>
                    <button key={index} type="button" aria-pressed={index === at} onClick={() => { setAt(index); setLarge(false); }}>{name(index)}</button>)}</div>}
            </div>
        </dialog>}
    </>;
}
