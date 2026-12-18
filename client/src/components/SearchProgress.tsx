import { useEffect, useRef, useState, type CSSProperties } from "react";
import { STAGES, STAGE_INDEX, type SearchStage } from "../search-stages.ts";
import { ruledOut, ruledOutReasons, type CheckedPhoto, type RailListing } from "../search-progress-view.ts";
import { reducedMotion, useRolling } from "../motion.ts";
import { InspectionLens } from "./InspectionLens.tsx";
import { PriceRail } from "./PriceRail.tsx";
import styles from "./SearchProgress.module.css";

export type { SearchStage, CheckedPhoto };

function Count({ value, label }: { value: number; label: string }) {
    const shown = Math.round(useRolling(value));
    return <span className={styles.count}><strong>{shown.toLocaleString("en-US")}</strong>{label}</span>;
}

const HEADLINE: Record<SearchStage, string> = {
    understanding: "Finding your card in the catalog",
    searching: "Searching eBay for matching copies",
    reviewing: "Confirming each listing is your card",
    assessing: "Checking condition from the seller photos",
    refreshing: "Confirming current prices and shipping",
    comparing: "Choosing your best deals",
};

/** Time left from the pace so far: each listing is confirmed once and, if it matches, checked once more. */
function useTimeLeft(stage: SearchStage, planned: number, identified: number, matched: number, assessed: number, graded: boolean) {
    const firstWork = useRef<number | null>(null);
    const label = useRef<string | null>(null);
    const done = identified + assessed;
    if (done > 0 && firstWork.current === null) firstWork.current = performance.now();
    if (done === 0) firstWork.current = null;
    if (stage === "refreshing" || stage === "comparing") return "Almost done";
    // The second matching delivered price determines how many labels we need.
    if (graded) return null;
    if (stage !== "reviewing" && stage !== "assessing" || firstWork.current === null) return null;
    const seconds = (performance.now() - firstWork.current) / 1000;
    if (done < 8 || seconds < 4) return label.current;
    const toConfirm = Math.max(planned, identified);
    const expectedChecks = identified ? matched / identified * toConfirm : toConfirm / 2;
    const remaining = Math.max(0, toConfirm - identified + Math.max(expectedChecks, matched) - assessed);
    const left = remaining / (done / seconds);
    label.current = left < 10 ? "A few seconds left" : left < 60 ? `About ${Math.ceil(left / 5) * 5} seconds left` : `About ${Math.round(left / 60)} minute${Math.round(left / 60) === 1 ? "" : "s"} left`;
    return label.current;
}

/** eBay serves the same photo at several sizes; ask for a larger one for the preview. */
const largerPhoto = (url: string) => /^https:\/\/i\.ebayimg\.com\//.test(url) ? url.replace(/\/s-l\d+(\.\w+)$/, "/s-l500$1") : url;
/** A larger photo eBay doesn't serve falls back once to the thumbnail it came from. */
const fallBack = (image: HTMLImageElement, original: string | undefined) => { if (!image.dataset.fallback && original) { image.dataset.fallback = "1"; image.src = original; } };

/** How long a ruled-out photo plays its exit before it settles into the tray. */
const LEAVE_MS = 900, SHEET_SIZE = 14, TRAY_SIZE = 18;
const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);

/** The verdict morph: ruled-out photos stay in the row just long enough to grey, show their reason and drop, then settle
 * into the tray. Unsure photos are not ruled out and stay in the row. Keys carry the verdict so a recheck brings a photo back. */
function useSettled(photos: CheckedPhoto[]) {
    const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
    const timers = useRef(new Map<string, number>());
    useEffect(() => {
        for (const photo of photos) {
            const key = `${photo.id}:${photo.verdict}`;
            if (!ruledOut(photo) || settled.has(key) || timers.current.has(key)) continue;
            timers.current.set(key, window.setTimeout(() => { timers.current.delete(key); setSettled(previous => new Set(previous).add(key)); }, reducedMotion() ? 0 : LEAVE_MS));
        }
    }, [photos, settled]);
    useEffect(() => () => { for (const timer of timers.current.values()) clearTimeout(timer); }, []);
    return (photo: CheckedPhoto) => settled.has(`${photo.id}:${photo.verdict}`);
}

/** hasPicks: provisional picks are already shown below, so the panel says the search is still looking past them. */
export function SearchProgress({ graded, stage, found, planned, identified, matched, assessed, photos, listings, hasPicks = false, onStop }: {
    graded: boolean; stage: SearchStage; found: number; planned: number; identified: number; matched: number; assessed: number; photos: CheckedPhoto[];
    listings: RailListing[]; hasPicks?: boolean; onStop: () => void;
}) {
    const current = STAGE_INDEX[stage];
    const timeLeft = useTimeLeft(stage, planned, identified, matched, assessed, graded);
    const headline = hasPicks ? stage === "refreshing" || stage === "comparing" ? "Lowest verified price so far is below · confirming prices and shipping" : "Lowest verified price so far is below · still checking for a lower one"
        : graded && stage === "reviewing" ? "Checking labels, lowest prices first"
        : graded && stage === "searching" && found > 0 ? "Checking prices and shipping" : HEADLINE[stage];
    // Confirming and condition checks run side by side; confirming stays lit until it catches up.
    const stillConfirming = stage === "assessing" && identified < planned;
    const panel = useRef<HTMLDivElement>(null);
    const [preview, setPreview] = useState<{ image: string; original: string; left: number; top: number; note?: string } | null>(null);
    const [trayOpen, setTrayOpen] = useState(false);
    const isSettled = useSettled(photos);
    const sheet = photos.filter(photo => !isSettled(photo)).slice(0, SHEET_SIZE);
    const tray = photos.filter(isSettled);
    const reasons = ruledOutReasons(tray);
    const reviewing = photos.filter(photo => photo.verdict === "busy").length;
    // The lens follows the newest card under review; between reviews it holds the last verdict.
    const lensPhoto = hasPicks ? undefined : photos.find(photo => photo.verdict === "busy") ?? sheet[0];
    const prices = new Map(listings.map(listing => [listing.id, listing]));
    const priceLabel = (photo: CheckedPhoto) => {
        if (photo.verdict === "busy") return "Checking";
        if (photo.verdict === "unchecked") return "Unsure";
        const listing = prices.get(photo.id);
        return photo.verdict === "pass" && listing ? `${money(listing.price)}${listing.delivered ? "" : " + ship"}` : photo.verdict === "pass" ? "Kept" : photo.note ?? "Ruled out";
    };
    const show = (photo: CheckedPhoto, target: HTMLElement) => {
        const box = target.getBoundingClientRect(), frame = panel.current!.getBoundingClientRect();
        setPreview({ image: largerPhoto(photo.image), original: photo.image, left: Math.max(100, box.left - frame.left + box.width / 2),
            top: hasPicks ? box.bottom - frame.top + 8 : box.top - frame.top - 8, note: photo.verdict === "busy" ? "Checking photos" : photo.note });
    };
    const hover = (photo: CheckedPhoto) => ({ tabIndex: 0, "aria-label": photo.verdict === "busy" ? "Checking photos" : photo.note,
        onMouseEnter: (event: { currentTarget: HTMLElement }) => show(photo, event.currentTarget), onFocus: (event: { currentTarget: HTMLElement }) => show(photo, event.currentTarget),
        onMouseLeave: () => setPreview(null), onBlur: () => setPreview(null) });
    const thumbnail = (photo: CheckedPhoto, size = 44) => <img src={photo.image} alt="" width={size} height={Math.round(size * 60 / 44)} loading="lazy" decoding="async" referrerPolicy="no-referrer" />;
    return <div ref={panel} className={styles.panel} data-has-picks={hasPicks || undefined}>
        <p className={styles.visuallyHidden} role="status">{headline}</p>
        <ol className={styles.track} aria-label="Search progress">
            {STAGES.map(({ label, color }, index) => {
                if (graded && index === 3) return null;
                const text = graded && index === 2 ? "Check labels" : label;
                const state = index < current && !(index === 2 && stillConfirming) ? "done" : index === current || index === 2 && stillConfirming ? "active" : "next";
                return <li key={label} data-state={state} style={{ "--stage": color } as CSSProperties} aria-current={index === current ? "step" : undefined}><span className={styles.bar} /><span className={styles.stageLabel}>{text}</span></li>;
            })}
        </ol>
        <div className={styles.headline} aria-hidden="true"><h3>{headline}</h3>{timeLeft && <span className={styles.timeLeft}>{timeLeft}</span>}</div>
        {found > 0 && <p className={styles.funnel}>
            <Count value={found} label="on eBay" />
            {!graded && (stage !== "searching" || identified > 0) && <><span className={styles.arrow} aria-hidden="true" /><Count value={matched} label="match your card" /></>}
            {assessed > 0 && <><span className={styles.arrow} aria-hidden="true" /><Count value={assessed} label={graded ? assessed === 1 ? "label checked" : "labels checked" : "condition checked"} /></>}
            {tray.length > 0 && <><span className={styles.arrow} aria-hidden="true" /><Count value={tray.length} label="ruled out" /></>}
        </p>}
        {photos.length > 0 && <div className={styles.inspection}>
            <div className={styles.listings}>
                <ul className={styles.sheet} aria-label="Seller photos being checked">
                    {sheet.map(photo => <li key={photo.id} {...hover(photo)} data-verdict={photo.verdict} data-look={photo.look} data-lensed={photo === lensPhoto && photo.verdict === "busy" || undefined}>
                        <span className={styles.thumb}>{thumbnail(photo)}{ruledOut(photo) && <span className={styles.reason}>✕ {photo.note}</span>}</span>
                        <span className={styles.label}>{priceLabel(photo)}</span>
                    </li>)}
                </ul>
                {!hasPicks && tray.length > 0 && <div className={styles.tray}>
                    <button type="button" className={styles.trayToggle} aria-expanded={trayOpen} onClick={() => setTrayOpen(!trayOpen)}>
                        <span className={styles.stack} aria-hidden="true">{tray.slice(0, 2).map(photo => <span key={photo.id}>{thumbnail(photo, 30)}</span>)}</span>
                        <span className={styles.trayTitle}>Ruled out · <strong key={tray.length} className={styles.trayCount}>{tray.length.toLocaleString("en-US")}</strong></span>
                        <span className={styles.chips}>{reasons.slice(0, 3).map(({ note, count }) => <span key={note} className={styles.chip}><span aria-hidden="true">✕</span> {note} <b>{count}</b></span>)}</span>
                        <span className={styles.trayAction}>{trayOpen ? "Close tray" : "Open tray"}</span>
                    </button>
                    {trayOpen && <ul className={styles.trayPhotos} aria-label="Listings ruled out">
                        {tray.slice(0, TRAY_SIZE).map(photo => <li key={photo.id} {...hover(photo)}>{thumbnail(photo, 36)}<span className={styles.chip}>{photo.note}</span></li>)}
                    </ul>}
                </div>}
            </div>
            {lensPhoto && <InspectionLens photo={lensPhoto} reviewing={reviewing} src={largerPhoto(lensPhoto.image)} onError={image => fallBack(image, lensPhoto.image)} />}
        </div>}
        {!hasPicks && listings.length > 1 && photos.length > 0 && <PriceRail listings={listings} photos={photos} finished={false} remaining={Math.max(0, planned - identified)} />}
        {preview && <span className={styles.preview} data-below={hasPicks || undefined} style={{ left: preview.left, top: preview.top }} aria-hidden="true">
            <img src={preview.image} alt="" referrerPolicy="no-referrer" decoding="async" onError={event => fallBack(event.currentTarget, preview.original)} />
            {preview.note && <span className={styles.previewNote}>{preview.note}</span>}
        </span>}
        <button type="button" className={styles.stop} onClick={onStop}>{hasPicks ? "Stop checking" : "Stop and show what's found"}</button>
    </div>;
}
