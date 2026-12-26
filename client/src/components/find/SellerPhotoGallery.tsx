import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { useBack } from "../../back.ts";
import { normalizedPhoto } from "../../../../shared/listing-evidence.ts";
import styles from "./SellerPhotoGallery.module.css";
import { StatusIcon } from "../common/StatusIcon";

type PhotoAlias = { url: string; duplicateOf: string };
/** Aliases come only from a byte comparison of this exact listing evidence version. */
export function sellerPhotoIdentity(url: string, duplicates: readonly PhotoAlias[] = []) {
    const aliases = new Map(duplicates.map(photo => [normalizedPhoto(photo.url), normalizedPhoto(photo.duplicateOf)]));
    const original = normalizedPhoto(url), visited = new Set<string>();
    let identity = original;
    while (aliases.has(identity)) {
        if (visited.has(identity)) return original;
        visited.add(identity);
        identity = aliases.get(identity)!;
    }
    return identity;
}

export function sellerPhotoUrls(images: readonly string[], duplicates: readonly PhotoAlias[] = []) {
    const photos = new Map<string, { url: string; size: number }>();
    for (const value of images) {
        try {
            const url = new URL(value);
            if (url.protocol !== "https:" || url.username || url.password || url.port || !/(^|\.)ebayimg\.com$/.test(url.hostname)) continue;
            const key = sellerPhotoIdentity(url.href, duplicates);
            const size = Number(url.pathname.match(/\/s-l(\d+)(?=\.)/)?.[1] ?? 0);
            const previous = photos.get(key);
            if (!previous || size > previous.size) photos.set(key, { url: url.href, size });
        } catch { /* Only supplied HTTPS seller-image URLs enter the gallery. */ }
    }
    return [...photos.values()].map(photo => photo.url);
}

/** A photo that has neither arrived nor failed by now gets a way to ask again. It still shows if it does arrive. */
const SLOW_MS = 12_000;
/** Give it the photo's URL as its key: a new photo starts over. */
function GalleryImage({ url, alt, eager = false, onReady, style }: { url: string; alt: string; eager?: boolean;
    onReady?: (size: { width: number; height: number }) => void; style?: CSSProperties }) {
    const [failed, setFailed] = useState(false);
    const [loaded, setLoaded] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [slow, setSlow] = useState(false);
    const waiting = eager && !loaded && !failed;
    useEffect(() => {
        if (!waiting) return;
        const timer = setTimeout(() => setSlow(true), SLOW_MS);
        return () => clearTimeout(timer);
    }, [waiting, attempt]);
    const retry = <button type="button" onClick={() => { setFailed(false); setLoaded(false); setSlow(false); setAttempt(value => value + 1); }}>Retry photo</button>;
    if (failed) return <div className={styles.imageError} role="status"><span>This photo could not load.</span>{retry}</div>;
    return <>{!loaded && (slow ? <div className={styles.imageSlow} role="status"><span>This photo is taking a while.</span>{retry}</div> : <span className={styles.imageLoading} aria-hidden="true">Loading photo…</span>)}<img key={`${url}:${attempt}`} src={url} alt={alt} loading={eager ? "eager" : "lazy"} decoding="async" draggable={false} style={style}
        onLoad={event => { setLoaded(true); onReady?.({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight }); }} onError={() => setFailed(true)} /></>;
}

/** One photo at its own shape. The first is the one a listing's thumbnail flies to. */
function PairPhoto({ url, caption, stage, title, position, count, onEnlarge }: { url: string; caption?: string; stage: boolean; title: string; position: number; count: number; onEnlarge: () => void }) {
    const [ratio, setRatio] = useState(3 / 4);
    return <figure className={styles.photo} style={{ "--ratio": Math.min(1.5, Math.max(.5, ratio)) } as CSSProperties}>
        <div className={styles.preview} data-photo-stage={stage || undefined}>
            <GalleryImage url={url} eager alt={`Seller photo ${position} of ${count}: ${title}`} onReady={size => { if (size.width && size.height) setRatio(size.width / size.height); }} />
            <button type="button" className={styles.enlarge} onClick={onEnlarge} aria-label={`Enlarge seller photo ${position}`} />
        </div>
        {caption && <figcaption>{caption}</figcaption>}
    </figure>;
}

/** A named subset of the photos (front, back, or the photos behind one condition finding). */
export interface PhotoView { key: string; label: string; urls: string[] }
interface Props { images: string[]; title: string; captions?: Record<string, string>; loading?: boolean; error?: string; onRetry?: () => void;
    openPhoto?: { url: string; requestId: number } | null;
    views?: PhotoView[]; activeView?: string; onView?: (key: string) => void }

export function SellerPhotoGallery({ images, title, captions = {}, loading = false, error, onRetry, openPhoto, views, activeView, onView }: Props) {
    const allUrls = sellerPhotoUrls(images);
    const view = views?.find(candidate => candidate.key === activeView);
    const inView = view ? allUrls.filter(photo => view.urls.some(other => normalizedPhoto(other) === normalizedPhoto(photo))) : [];
    const urls = inView.length ? inView : allUrls;
    const [selectedUrl, setSelectedUrl] = useState<string | null>(null);
    const [open, setOpen] = useState(false);
    const [zoom, setZoom] = useState(1);
    const [dragging, setDragging] = useState(false);
    const [viewportSize, setViewportSize] = useState({ width: 0, height: 0 });
    const [naturalSize, setNaturalSize] = useState<{ url: string; width: number; height: number } | null>(null);
    const dialog = useRef<HTMLDialogElement>(null);
    const viewport = useRef<HTMLDivElement>(null);
    const opener = useRef<HTMLElement | null>(null);
    const handledPhotoRequest = useRef<number | null>(null);
    const drag = useRef<{ x: number; y: number; left: number; top: number; id: number } | null>(null);
    const headingId = useId();
    const index = Math.max(0, urls.findIndex(photo => selectedUrl !== null && normalizedPhoto(photo) === normalizedPhoto(selectedUrl)));
    const url = urls[index];
    const dimensions = naturalSize?.url === url ? naturalSize : null;
    const fitScale = dimensions ? Math.min(viewportSize.width / dimensions.width, viewportSize.height / dimensions.height) : 1;
    const fitWidth = dimensions ? dimensions.width * fitScale : viewportSize.width;
    const fitHeight = dimensions ? dimensions.height * fitScale : viewportSize.height;
    const choose = (next: number) => { setSelectedUrl(urls[(next + urls.length) % urls.length] ?? null); setZoom(1); };
    const close = () => setOpen(false);
    useBack(open, close);
    const photoIdentity = urls.map(normalizedPhoto).join("|");
    useEffect(() => {
        if (!openPhoto || handledPhotoRequest.current === openPhoto.requestId) return;
        const requested = urls.find(photo => normalizedPhoto(photo) === normalizedPhoto(openPhoto.url));
        if (!requested) return;
        handledPhotoRequest.current = openPhoto.requestId;
        setSelectedUrl(requested); setZoom(1);
    }, [openPhoto, photoIdentity]);
    useEffect(() => {
        if (!open || !dialog.current) return;
        const element = dialog.current;
        opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
        element.showModal();
        const previousOverflow = document.body.style.overflow;
        document.body.style.overflow = "hidden";
        return () => { element.close(); document.body.style.overflow = previousOverflow; opener.current?.focus({ preventScroll: true }); };
    }, [open]);
    useEffect(() => {
        if (!open || !viewport.current) return;
        const element = viewport.current;
        const measure = () => setViewportSize(previous => previous.width === element.clientWidth && previous.height === element.clientHeight
            ? previous : { width: element.clientWidth, height: element.clientHeight });
        measure();
        const observer = new ResizeObserver(measure);
        observer.observe(element);
        return () => observer.disconnect();
    }, [open]);
    // Store the center of the visible crop in photo-relative coordinates.
    const focalPoint = useRef({ x: 0.5, y: 0.5, url, zoom });
    useLayoutEffect(() => {
        const element = viewport.current;
        if (!open || !element || !viewportSize.width || !viewportSize.height) return;
        const point = focalPoint.current;
        if (point.url !== url || point.zoom !== zoom) {
            Object.assign(point, { x: 0.5, y: 0.5, url, zoom });
        }
        element.scrollLeft = point.x * element.scrollWidth - element.clientWidth / 2;
        element.scrollTop = point.y * element.scrollHeight - element.clientHeight / 2;
        function rememberCrop() {
            // Ignore scroll events from an intermediate layout during rotation.
            if (!element || element.clientWidth !== viewportSize.width || element.clientHeight !== viewportSize.height) return;
            point.x = (element.scrollLeft + element.clientWidth / 2) / element.scrollWidth;
            point.y = (element.scrollTop + element.clientHeight / 2) / element.scrollHeight;
        }
        element.addEventListener("scroll", rememberCrop);
        return () => element.removeEventListener("scroll", rememberCrop);
    }, [open, zoom, url, fitWidth, fitHeight, viewportSize]);
    const pointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
        if (zoom <= 1 || event.button !== 0 || (event.target instanceof Element && event.target.closest("button"))) return;
        const element = event.currentTarget;
        drag.current = { x: event.clientX, y: event.clientY, left: element.scrollLeft, top: element.scrollTop, id: event.pointerId };
        element.setPointerCapture(event.pointerId); setDragging(true); event.preventDefault();
    };
    const pointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
        const origin = drag.current;
        if (!origin || origin.id !== event.pointerId) return;
        event.currentTarget.scrollLeft = origin.left - (event.clientX - origin.x);
        event.currentTarget.scrollTop = origin.top - (event.clientY - origin.y);
    };
    const pointerUp = () => { drag.current = null; setDragging(false); };
    const controls = (modal = false) => <div className={styles.navigation}>
        <button type="button" disabled={urls.length < 2} onClick={() => choose(index - 1)} aria-label="Previous seller photo">← <span>Previous</span></button>
        <span className={styles.count} role="status" aria-live={modal ? "polite" : "off"}>{urls.length ? `${index + 1} / ${urls.length}` : "No photos"}</span>
        <button type="button" disabled={urls.length < 2} onClick={() => choose(index + 1)} aria-label="Next seller photo"><span>Next</span> →</button>
    </div>;
    // Two photos side by side, the front and the back when a listing has both.
    const first = Math.max(0, Math.min(index, urls.length - 2));
    return <div className={styles.gallery}>
        <h4 className={styles.heading}>Seller photos</h4>
        {url ? <>
            <div className={styles.pair}>{urls.slice(first, first + 2).map((photo, offset) => <PairPhoto key={photo} url={photo} caption={captions[normalizedPhoto(photo)]}
                stage={offset === 0} title={title} position={first + offset + 1} count={urls.length} onEnlarge={() => { choose(first + offset); setOpen(true); }} />)}</div>
            {urls.length > 2 && controls()}
            {views && views.length > 1 && <div className={styles.views} role="group" aria-label="Show photos">{views.map(option => <button key={option.key} type="button"
                aria-pressed={(view?.key ?? "all") === option.key} onClick={() => onView?.(option.key)}>{option.label}<span>{option.urls.length}</span></button>)}</div>}
            {urls.length > 2 && <div className={styles.thumbnails} aria-label="Choose a seller photo">{urls.map((photo, position) => <button key={photo} type="button" aria-pressed={photo === url} aria-label={`Show seller photo ${position + 1} of ${urls.length}`} onClick={() => choose(position)}>
                <img src={photo} alt="" loading="lazy" decoding="async" onError={event => { event.currentTarget.style.visibility = "hidden"; }} />
                <span>{position + 1}</span>
            </button>)}</div>}
        </> : <div className={styles.empty}>No seller photos are available yet.</div>}
        {loading && <p className={styles.status} role="status">Loading the full gallery…</p>}
        {error && <div className={styles.loadError} role="status"><p><StatusIcon tone="warning" size={14} /> {error}</p>{onRetry && <button type="button" onClick={onRetry} disabled={loading}>Retry loading photos</button>}</div>}
        {open && <dialog ref={dialog} className={styles.lightbox} aria-labelledby={headingId} onCancel={event => { event.preventDefault(); close(); }} onClick={event => { if (event.target === event.currentTarget) close(); }}
            onKeyDown={event => {
                if (event.altKey || event.ctrlKey || event.metaKey) return;
                if (zoom > 1 && event.shiftKey && ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) {
                    event.preventDefault(); viewport.current?.scrollBy({ left: event.key === "ArrowLeft" ? -80 : event.key === "ArrowRight" ? 80 : 0,
                        top: event.key === "ArrowUp" ? -80 : event.key === "ArrowDown" ? 80 : 0 }); return;
                }
                if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); choose(index + (event.key === "ArrowLeft" ? -1 : 1)); }
                if (event.key === "+" || event.key === "=") { event.preventDefault(); setZoom(value => Math.min(4, value + .5)); }
                if (event.key === "-") { event.preventDefault(); setZoom(value => Math.max(1, value - .5)); }
            }}>
            <div className={styles.modalLayout}>
                <header className={styles.modalHeader}><div><h4 id={headingId}>Seller photos</h4><p>{title}</p></div><button type="button" className={styles.close} onClick={close} autoFocus>Close <span aria-hidden="true">×</span></button></header>
                <div ref={viewport} className={`${styles.viewport} ${zoom > 1 ? styles.zoomed : ""} ${dragging ? styles.dragging : ""}`} tabIndex={0} role="region" aria-label="Seller photo. When zoomed, Shift and arrow keys move around the photo." onPointerDown={pointerDown} onPointerMove={pointerMove} onPointerUp={pointerUp} onPointerCancel={pointerUp} onLostPointerCapture={pointerUp}>
                    <div className={styles.zoomCanvas} style={{ width: Math.max(viewportSize.width, fitWidth * zoom), height: Math.max(viewportSize.height, fitHeight * zoom) }}>{url && <GalleryImage key={url} url={url} alt={`Enlarged seller photo ${index + 1} of ${urls.length}: ${title}`} eager
                        style={{ width: fitWidth * zoom, height: fitHeight * zoom }} onReady={size => setNaturalSize({ url, ...size })} />}</div>
                </div>
                <div className={styles.modalToolbar}>{controls(true)}<div className={styles.zoomControls} aria-label="Photo zoom">
                    <button type="button" onClick={() => setZoom(value => Math.max(1, value - .5))} disabled={zoom <= 1} aria-label="Zoom out">−</button>
                    <button type="button" onClick={() => setZoom(1)} aria-label="Fit photo to view">{zoom === 1 ? "Fit" : `${Math.round(zoom * 100)}%`}</button>
                    <button type="button" onClick={() => setZoom(value => Math.min(4, value + .5))} disabled={zoom >= 4} aria-label="Zoom in">+</button>
                </div>{url && <a href={url} target="_blank" rel="noopener noreferrer">Open original ↗</a>}</div>
                <p className={styles.hint}>{window.matchMedia("(pointer: coarse)").matches ? zoom > 1 ? "Drag to move around the photo." : "Zoom in to inspect details."
                    : zoom > 1 ? "Drag or Shift + arrow keys to pan. Arrow keys change photos." : "Zoom in to inspect details. Use arrow keys for photos and Escape to close."}</p>
            </div>
        </dialog>}
    </div>;
}
