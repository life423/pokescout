import { useEffect, useRef, useState, type CSSProperties } from "react";
import { STAGES, STAGE_INDEX, type SearchStage } from "../search-stages.ts";
import { ruledOut, ruledOutReasons, type CheckedPhoto, type PricedListing } from "../search-progress-view.ts";
import { leftToCheck, type Spot } from "../cards-to-beat.ts";
import { fallBack, largerPhoto } from "../listing-photo.ts";
import { useBack } from "../back.ts";
import { reducedMotion, useRolling } from "../motion.ts";
import { usePhone } from "../phone.ts";
import { InspectionLens } from "./InspectionLens.tsx";
import { CardsToBeat } from "./CardsToBeat.tsx";
import styles from "./SearchProgress.module.css";

export type { SearchStage, CheckedPhoto };

function Count({ value, label, color }: { value: number; label: string; color: string }) {
    const shown = Math.round(useRolling(value));
    return <span className={styles.count}><strong style={{ color }}>{shown.toLocaleString("en-US")}</strong>{label}</span>;
}

const HEADLINE: Record<SearchStage, string> = {
    understanding: "Finding your card in the catalog",
    searching: "Searching eBay for matching copies",
    reviewing: "Confirming each listing is your card",
    assessing: "Checking condition from the seller photos",
    refreshing: "Confirming current prices and shipping",
    comparing: "Choosing your best deals",
};

/** How far through the photo checks the search is, as a plain count rather than a guessed clock. Once every listing has had
 * its first look, the count moves on to the condition checks of the copies that match, so it never sits at "all checked". */
function checkedCount(stage: SearchStage, planned: number, identified: number, matched: number, assessed: number, graded: boolean) {
    if (planned <= 0 || stage === "understanding" || stage === "searching") return null;
    const count = (done: number, total: number) => `${Math.min(done, total).toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`;
    if (!graded && identified >= planned && matched > 0) return `${count(assessed, matched)} checked for condition`;
    const total = Math.max(planned, identified), noun = graded ? total === 1 ? "label" : "labels" : total === 1 ? "listing" : "listings";
    return `${count(identified, total)} ${noun} checked`;
}

/** How long a ruled-out photo plays its exit before it settles into the tray. */
const LEAVE_MS = 900, SHEET_SIZE = 14, TRAY_SIZE = 18;
/** Whole dollars from $1,000 up, so a $15,000 copy fits under its thumbnail. */
const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: value >= 1000 ? 0 : 2 }).format(value);

/** The verdict morph: ruled-out photos stay in the row just long enough to grey, show their reason and drop, then settle
 * into the tray. Copies still open are not ruled out and stay in the row. Keys carry the verdict so a recheck brings a photo back. */
function useSettled(photos: CheckedPhoto[]) {
    const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
    const timers = useRef(new Map<string, number>());
    useEffect(() => {
        for (const photo of photos) {
            const key = `${photo.id}:${photo.verdict}`;
            if (!ruledOut(photo) || photo.filed || settled.has(key) || timers.current.has(key)) continue;
            timers.current.set(key, window.setTimeout(() => { timers.current.delete(key); setSettled(previous => new Set(previous).add(key)); }, reducedMotion() ? 0 : LEAVE_MS));
        }
    }, [photos, settled]);
    useEffect(() => () => { for (const timer of timers.current.values()) clearTimeout(timer); }, []);
    return (photo: CheckedPhoto) => photo.filed || settled.has(`${photo.id}:${photo.verdict}`);
}

/** How long the lens holds a finished card's verdict before it moves to the next card under review. */
const VERDICT_HOLD_MS = 1200;
/** The lens stays on one card until its check returns, so with many reviews in flight it doesn't flicker between them;
 * it then shows the verdict briefly and moves to the newest card still under review. */
function useLensPhoto(photos: CheckedPhoto[]) {
    const [lensId, setLensId] = useState<string | null>(null);
    const current = photos.find(photo => photo.id === lensId);
    const next = photos.find(photo => photo.verdict === "busy") ?? photos[0];
    const settled = current && current.verdict !== "busy";
    const nextId = useRef(next?.id ?? null);
    nextId.current = next?.id ?? null;
    useEffect(() => {
        if (!current) { setLensId(nextId.current); return; }
        if (!settled) return;
        // Timed from the verdict, not from later arrivals, so a stream of new reviews can't hold the lens still.
        const timer = setTimeout(() => setLensId(nextId.current), reducedMotion() ? 0 : VERDICT_HOLD_MS);
        return () => clearTimeout(timer);
    }, [current?.id, settled, current === undefined && next?.id]);
    return current ?? next;
}

/** hasPicks: copies that passed are already shown below; nothing is called a deal until every listing is checked. */
export function SearchProgress({ graded, stage, found, planned, identified, matched, assessed, photos, listings, spots, hasPicks = false, onStop, onOpen }: {
    graded: boolean; stage: SearchStage; found: number; planned: number; identified: number; matched: number; assessed: number; photos: CheckedPhoto[];
    listings: PricedListing[]; spots: Spot[]; hasPicks?: boolean; onStop: () => void; onOpen?: (id: string) => void;
}) {
    const current = STAGE_INDEX[stage];
    const progressCount = checkedCount(stage, planned, identified, matched, assessed, graded);
    const headline = hasPicks ? stage === "refreshing" || stage === "comparing" ? "Copies that passed are below · confirming prices and shipping" : "Copies that passed are below · still checking the rest"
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
    const lensPhoto = useLensPhoto(hasPicks ? [] : photos);
    const prices = new Map(listings.map(listing => [listing.id, listing]));
    const taskLabel = (photo: CheckedPhoto) => photo.look === "identity" ? "Identify" : photo.look === "label" ? "Label" : "Condition";
    const priceLabel = (photo: CheckedPhoto) => {
        if (photo.verdict === "busy") return taskLabel(photo);
        if (photo.verdict === "unchecked" && photo.note === "Skipped") return "Skipped";
        if (photo.verdict === "unchecked" && photo.look === "identity") return "Next up";
        const listing = prices.get(photo.id);
        if (photo.verdict === "unchecked") return listing ? money(listing.price) : "Checked";
        return photo.verdict === "pass" && listing ? `${money(listing.price)}${listing.delivered ? "" : " + ship"}` : photo.verdict === "pass" ? "Kept" : photo.note ?? "Ruled out";
    };
    const show = (photo: CheckedPhoto, target: HTMLElement) => {
        const box = target.getBoundingClientRect(), frame = panel.current!.getBoundingClientRect();
        setPreview({ image: largerPhoto(photo.image), original: photo.image, left: Math.max(100, box.left - frame.left + box.width / 2),
            top: hasPicks ? box.bottom - frame.top + 8 : box.top - frame.top - 8, note: photo.verdict === "busy" ? taskLabel(photo) : photo.note });
    };
    const hover = (photo: CheckedPhoto) => ({ tabIndex: 0, "aria-label": photo.verdict === "busy" ? taskLabel(photo) : photo.note,
        onMouseEnter: (event: { currentTarget: HTMLElement }) => show(photo, event.currentTarget), onFocus: (event: { currentTarget: HTMLElement }) => show(photo, event.currentTarget),
        onMouseLeave: () => setPreview(null), onBlur: () => setPreview(null) });
    // Phones have no room for a separate tray, so the count itself opens the ruled-out photos over the panel.
    const inCounts = usePhone() && !hasPicks, openCount = inCounts && trayOpen && tray.length > 0;
    useBack(openCount, () => setTrayOpen(false), panel);
    const thumbnail = (photo: CheckedPhoto, size = 44) => <img src={photo.image} alt="" width={size} height={Math.round(size * 60 / 44)} loading="lazy" decoding="async" referrerPolicy="no-referrer" />;
    const chip = ({ note, count }: { note: string; count: number }) => <span key={note} className={styles.chip}><span aria-hidden="true">−</span> {note} <b>{count}</b></span>;
    const trayPhotos = <ul className={styles.trayPhotos} aria-label="Listings ruled out">
        {tray.slice(0, TRAY_SIZE).map(photo => <li key={photo.id} {...hover(photo)}>{thumbnail(photo, 36)}<span className={styles.chip}>{photo.note}</span></li>)}
    </ul>;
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
        <div className={styles.headline}><h3 aria-hidden="true">{headline}</h3>{progressCount && <span className={styles.checkedCount}>{progressCount}</span>}</div>
        {found > 0 && <div className={styles.funnel} onKeyDown={event => { if (event.key === "Escape") setTrayOpen(false); }}>
            <Count color="var(--stage-search)" value={found} label="on eBay" />
            {!graded && (stage !== "searching" || identified > 0) && <><span className={styles.arrow} aria-hidden="true" /><Count color="var(--stage-confirm)" value={matched} label="possible matches" /></>}
            {assessed > 0 && <><span className={styles.arrow} aria-hidden="true" /><Count color="var(--verified)" value={assessed} label={graded ? assessed === 1 ? "label checked" : "labels checked" : "condition checked"} /></>}
            {tray.length > 0 && (inCounts ? <button type="button" className={styles.ruledCount} aria-expanded={openCount} onClick={() => setTrayOpen(!trayOpen)}>
                <span className={styles.stack} aria-hidden="true">{tray.slice(0, 2).map(photo => <span key={photo.id}>{thumbnail(photo, 20)}</span>)}</span>
                <span className={styles.count}><strong key={tray.length} className={styles.trayCount}>{tray.length.toLocaleString("en-US")}</strong>ruled out</span>
            </button> : <><span className={styles.arrow} aria-hidden="true" /><Count color="var(--text-muted)" value={tray.length} label="ruled out" /></>)}
            {openCount && <div className={styles.ruledList}><div className={styles.reasons}>{reasons.map(chip)}</div>{trayPhotos}</div>}
        </div>}
        {photos.length > 0 && <div className={styles.inspection}>
            <div className={styles.listings}>
                <ul data-inspection-row className={styles.sheet} aria-label="Seller photos being checked">
                    {sheet.map(photo => <li key={photo.id} data-photo-id={photo.id} {...hover(photo)} data-verdict={photo.verdict} data-look={photo.look} data-unquoted={prices.get(photo.id)?.delivered === false || undefined} data-lensed={photo === lensPhoto && photo.verdict === "busy" || undefined}>
                        <span className={styles.thumb}>{thumbnail(photo)}{ruledOut(photo) && <span className={styles.reason}>− {photo.note}</span>}</span>
                        <span className={styles.label}>{priceLabel(photo)}</span>
                    </li>)}
                </ul>
                {/* Here from the start, so the first ruled-out copy does not push cards to beat down. */}
                {!hasPicks && !inCounts && <div className={styles.tray}>
                    <button type="button" className={styles.trayToggle} aria-expanded={trayOpen} disabled={!tray.length} onClick={() => setTrayOpen(!trayOpen)}>
                        <span className={styles.stack} aria-hidden="true">{tray.slice(0, 2).map(photo => <span key={photo.id}>{thumbnail(photo, 30)}</span>)}</span>
                        <span className={styles.trayTitle}>Ruled out · <strong key={tray.length} className={styles.trayCount}>{tray.length.toLocaleString("en-US")}</strong></span>
                        <span className={styles.chips}>{reasons.slice(0, 3).map(chip)}</span>
                        {tray.length > 0 && <span className={styles.trayAction}>{trayOpen ? "Close tray" : "Open tray"}</span>}
                    </button>
                    {trayOpen && trayPhotos}
                </div>}
            </div>
            {lensPhoto && <InspectionLens photo={lensPhoto} reviewing={reviewing} src={largerPhoto(lensPhoto.image)} onError={image => fallBack(image, lensPhoto.image)} />}
        </div>}
        {!hasPicks && listings.length > 1 && photos.length > 0 && <CardsToBeat spots={spots} listings={listings} photos={photos} onOpen={onOpen}
            left={leftToCheck({ planned, identified, matched, assessed, graded, choosing: stage === "refreshing" || stage === "comparing" })} />}
        {preview && <span className={styles.preview} data-below={hasPicks || undefined} style={{ left: preview.left, top: preview.top }} aria-hidden="true">
            <img src={preview.image} alt="" referrerPolicy="no-referrer" decoding="async" onError={event => fallBack(event.currentTarget, preview.original)} />
            {preview.note && <span className={styles.previewNote}>{preview.note}</span>}
        </span>}
        <button type="button" className={styles.stop} onClick={onStop}>{hasPicks ? "Stop checking" : "Stop and show what's found"}</button>
    </div>;
}
