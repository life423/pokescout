import { useEffect, useRef, useState, type CSSProperties } from "react";
import { flushSync } from "react-dom";
import { STAGES, STAGE_INDEX, type SearchStage } from "./search-stages.ts";
import { ruledOut, type CheckedPhoto, type PricedListing } from "./search-progress-view.ts";
import { leftToCheck, type Spot } from "./cards-to-beat.ts";
import { fallBack, largerPhoto } from "./listing-photo.ts";
import { reducedMotion, useRolling } from "../../motion.ts";
import { usePhone } from "../../phone.ts";
import { SizeIcon } from "../common/SizeIcon.tsx";
import { foldPanel, readPanel } from "./fold-panel.ts";
import { InspectionLens } from "./InspectionLens.tsx";
import { CardsToBeat } from "./CardsToBeat.tsx";
import { SearchClock } from "./SearchClock.tsx";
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
 * its first look, the count moves on to the condition checks of the copies that match, so it never sits at "all checked".
 * short: a phone names the stage beside the count, and both stay on one line. */
function checkedCount(stage: SearchStage, planned: number, identified: number, matched: number, assessed: number, graded: boolean, short: boolean) {
    if (planned <= 0 || stage === "understanding" || stage === "searching") return null;
    const count = (done: number, total: number) => `${Math.min(done, total).toLocaleString("en-US")} of ${total.toLocaleString("en-US")}`;
    if (!graded && identified >= planned && matched > 0) return `${count(assessed, matched)} ${short ? "conditions" : "checked for condition"}`;
    const total = Math.max(planned, identified), noun = graded ? total === 1 ? "label" : "labels" : total === 1 ? "listing" : "listings";
    return `${count(identified, total)} ${noun}${short ? "" : " checked"}`;
}

/** A ruled-out copy stays long enough to read its reason. One whose check gave no answer just fades out. The stylesheet's leaving animations take as long. */
const LEAVE_MS = 2600, QUIET_LEAVE_MS = 500, SHEET_SIZE = 14;
/** Whole dollars from $1,000 up, so a $15,000 copy fits under its thumbnail. */
const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: value >= 1000 ? 0 : 2 }).format(value);

/** The verdict morph: ruled-out photos grey and show their reason in the row, then leave it. A copy ruled out by its title
 * never enters the row. Copies still open are not ruled out and stay in the row. Keys carry the verdict so a recheck brings a photo back. */
function useSettled(photos: CheckedPhoto[]) {
    const [settled, setSettled] = useState<ReadonlySet<string>>(new Set());
    const timers = useRef(new Map<string, number>());
    useEffect(() => {
        for (const photo of photos) {
            const key = `${photo.id}:${photo.verdict}`;
            if (!ruledOut(photo) && photo.verdict !== "left" || photo.filed || settled.has(key) || timers.current.has(key)) continue;
            timers.current.set(key, window.setTimeout(() => { timers.current.delete(key); setSettled(previous => new Set(previous).add(key)); }, ruledOut(photo) ? LEAVE_MS : QUIET_LEAVE_MS));
        }
    }, [photos, settled]);
    useEffect(() => () => { for (const timer of timers.current.values()) clearTimeout(timer); }, []);
    return (photo: CheckedPhoto) => photo.filed || settled.has(`${photo.id}:${photo.verdict}`);
}

/** The newest cards stacked in the slim bar, front one first, each turned a little. */
const STACK = [12, -2, -16];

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

/** hasPicks: copies that passed are already shown below; nothing is called a deal until every listing is checked.
 * On a phone the panel is compact and follows from the start; it can be minimized into a slim bar for the rest of the search. The card under review and
 * Cards to beat come after it there and scroll with the page. */
export function SearchProgress({ graded, stage, found, planned, identified, matched, assessed, photos, listings, spots, hasPicks = false, startedAt = null, onStop, onOpen }: {
    /** When this page started the search. */ startedAt?: number | null;
    graded: boolean; stage: SearchStage; found: number; planned: number; identified: number; matched: number; assessed: number; photos: CheckedPhoto[];
    listings: PricedListing[]; spots: Spot[]; hasPicks?: boolean; onStop: () => void; onOpen?: (id: string) => void;
}) {
    const current = STAGE_INDEX[stage];
    const phone = usePhone(), compact = phone || hasPicks;
    const progressCount = checkedCount(stage, planned, identified, matched, assessed, graded, phone);
    const headline = hasPicks ? stage === "refreshing" || stage === "comparing" ? `${graded ? "Copies that passed are" : "The leading copy is"} below · confirming prices and shipping` : `${graded ? "Copies that passed are" : "The leading copy is"} below · still checking the rest`
        : graded && stage === "reviewing" ? "Checking labels, lowest prices first"
        : graded && stage === "searching" && found > 0 ? "Checking prices and shipping" : HEADLINE[stage];
    // Confirming and condition checks run side by side; confirming stays lit until it catches up.
    const stillConfirming = stage === "assessing" && identified < planned;
    const panel = useRef<HTMLDivElement>(null);
    const [small, setSmall] = useState(false), sizeButton = useRef<HTMLButtonElement>(null), endFold = useRef(() => {});
    useEffect(() => () => endFold.current(), []);
    /** The other size takes this one's place. The button for going back gets the focus, and while the panel is pinned the copies under it stay where they are. */
    const resize = (next: boolean) => {
        const below = () => panel.current!.getBoundingClientRect().top - parseFloat(getComputedStyle(panel.current!).top), pinned = Math.abs(below()) < 1;
        endFold.current();
        const place = window.scrollY - panel.current!.offsetHeight, looked = readPanel(panel.current!);
        // Some browsers would also hold the page themselves, sometimes on top of this, so that rests for the change.
        const page = document.documentElement.style;
        page.setProperty("overflow-anchor", "none");
        flushSync(() => { setPreview(null); setSmall(next); });
        if (pinned) {
            window.scrollTo({ top: place + panel.current!.offsetHeight, behavior: "instant" });
            // Barely scrolled past, that would unpin it: then it stays at the top instead.
            window.scrollBy({ top: Math.max(0, below()), behavior: "instant" });
        }
        requestAnimationFrame(() => requestAnimationFrame(() => page.removeProperty("overflow-anchor")));
        endFold.current = foldPanel(panel.current!, looked, pinned);
        sizeButton.current?.focus({ preventScroll: true });
    };
    const [preview, setPreview] = useState<{ image: string; original: string; left: number; top: number; note?: string } | null>(null);
    const isSettled = useSettled(photos);
    const sheet = photos.filter(photo => !isSettled(photo)).slice(0, SHEET_SIZE);
    const ruledOutCount = photos.filter(ruledOut).length;
    const reviewing = photos.filter(photo => photo.verdict === "busy").length;
    // The lens follows the newest card under review; between reviews it holds the last verdict.
    // With nothing else to show it keeps the first card, so the layout around it never moves.
    const lensPhoto = useLensPhoto(hasPicks ? [] : photos.filter(photo => photo.verdict !== "left")) ?? (hasPicks ? undefined : photos[0]);
    const toBeat = !hasPicks && listings.length > 1;
    const prices = new Map(listings.map(listing => [listing.id, listing]));
    const taskLabel = (photo: CheckedPhoto) => photo.look === "identity" ? "Identify" : photo.look === "label" ? "Label" : "Condition";
    const priceLabel = (photo: CheckedPhoto) => {
        if (photo.verdict === "busy") return taskLabel(photo);
        if (photo.verdict === "unchecked" && photo.look === "identity") return "Next up";
        const listing = prices.get(photo.id);
        if (photo.verdict === "unchecked") return listing ? money(listing.price) : "Checked";
        return photo.verdict === "pass" && listing ? `${money(listing.price)}${listing.delivered ? "" : " + ship"}` : photo.verdict === "pass" ? "Kept" : photo.note ?? "Ruled out";
    };
    const show = (photo: CheckedPhoto, target: HTMLElement) => {
        const box = target.getBoundingClientRect(), frame = panel.current!.getBoundingClientRect();
        setPreview({ image: largerPhoto(photo.image), original: photo.image, left: Math.max(100, Math.min(frame.width - 100, box.left - frame.left + box.width / 2)),
            top: compact ? box.bottom - frame.top + 8 : box.top - frame.top - 8, note: photo.verdict === "busy" ? taskLabel(photo) : photo.note });
    };
    const hover = (photo: CheckedPhoto) => ({ tabIndex: 0, "aria-label": photo.verdict === "busy" ? taskLabel(photo) : photo.note,
        onMouseEnter: (event: { currentTarget: HTMLElement }) => show(photo, event.currentTarget), onFocus: (event: { currentTarget: HTMLElement }) => show(photo, event.currentTarget),
        onMouseLeave: () => setPreview(null), onBlur: () => setPreview(null) });
    const thumbnail = (photo: CheckedPhoto) => <img src={photo.image} alt="" width={44} height={60} loading="lazy" decoding="async" referrerPolicy="no-referrer" />;
    const stageText = (index: number) => graded && index === 2 ? "Check labels" : STAGES[index]!.label;
    const stageState = (index: number) => index < current && !(index === 2 && stillConfirming) ? "done" : index === current || index === 2 && stillConfirming ? "active" : "next";
    const shortText = <span className={styles.slimText}><b>{stageText(current)}</b>{progressCount && <span className={styles.checkedCount}>{progressCount}</span>}</span>;
    const slimTrack = <span className={styles.slimTrack} data-fold-track>{STAGES.map(({ label, color }, index) => graded && index === 3 ? null
        : <i key={label} className={styles.bar} data-state={stageState(index)} style={{ "--stage": color } as CSSProperties} />)}</span>;
    const funnel = found > 0 && <div className={styles.funnel}>
        <Count color="var(--stage-search)" value={found} label="on eBay" />
        {!graded && (stage !== "searching" || identified > 0) && <><span className={styles.arrow} aria-hidden="true" /><Count color="var(--stage-confirm)" value={matched} label="possible matches" /></>}
        {assessed > 0 && <><span className={styles.arrow} aria-hidden="true" /><Count color="var(--verified)" value={assessed} label={graded ? assessed === 1 ? "label checked" : "labels checked" : "condition checked"} /></>}
        {ruledOutCount > 0 && <span className={styles.ruledOut}><span className={styles.arrow} aria-hidden="true" /><Count color="var(--text-muted)" value={ruledOutCount} label="ruled out" /></span>}
    </div>;
    const looking = <>
        {lensPhoto && <InspectionLens photo={lensPhoto} reviewing={reviewing} src={largerPhoto(lensPhoto.image)} onError={image => fallBack(image, lensPhoto.image)} />}
        {toBeat && <CardsToBeat spots={spots} listings={listings} photos={photos} onOpen={onOpen}
            left={leftToCheck({ planned, identified, matched, assessed, graded, choosing: stage === "refreshing" || stage === "comparing" })} />}
    </>;
    const status = <p className={styles.visuallyHidden} role="status">{headline}</p>;
    const slim = <div key="slim" ref={panel} className={styles.folded} data-follows>
        {status}
        <button ref={sizeButton} type="button" className={styles.slim} data-fold-surface onClick={() => resize(false)}>
            {shortText}<span className={styles.slimFoot}>{slimTrack}{sheet.length > 0 && <span className={styles.stack} data-fold-stack aria-hidden="true">{sheet.slice(0, STACK.length).map((photo, index) => <span key={photo.id} data-turn={STACK[index]} data-verdict={photo.verdict} style={{ "--turn": `${STACK[index]}deg`, zIndex: STACK.length - index } as CSSProperties}>{thumbnail(photo)}</span>)}</span>}
                <span className={styles.size} data-fold-fade><SizeIcon to="big" />{sheet.length > 0 ? "Show cards" : "Expand"}</span></span>
        </button>
    </div>;
    const whole = <div key="whole" ref={panel} className={styles.panel} data-graded={graded || undefined} data-compact={compact || undefined} data-follows={phone || undefined}>
        {status}
        {phone && shortText}
        {phone && <SearchClock startedAt={startedAt} graded={graded} />}
        <ol className={styles.track} data-fold-track aria-label="Search progress">
            {STAGES.map(({ label, color }, index) => {
                if (graded && index === 3) return null;
                return <li key={label} data-state={stageState(index)} style={{ "--stage": color } as CSSProperties} aria-current={index === current ? "step" : undefined}><span className={styles.bar} /><span className={styles.stageLabel}>{stageText(index)}</span></li>;
            })}
        </ol>
        {!phone && <div className={styles.headline}><h3 aria-hidden="true">{headline}</h3><span className={styles.pace}>{progressCount && <span className={styles.checkedCount}>{progressCount}</span>}<SearchClock startedAt={startedAt} graded={graded} /></span></div>}
        {!phone && funnel}
        {photos.length > 0 && <div className={styles.inspection} data-spots={toBeat ? spots.length : undefined}>
            <ul data-inspection-row className={styles.sheet} aria-label="Seller photos being checked">
                {sheet.map(photo => <li key={photo.id} data-photo-id={photo.id} {...photo.verdict !== "left" && hover(photo)} data-verdict={photo.verdict} data-look={photo.look} data-unquoted={prices.get(photo.id)?.delivered === false || undefined} data-lensed={!compact && photo === lensPhoto && photo.verdict === "busy" || undefined}>
                    <span className={styles.thumb}>{thumbnail(photo)}</span>
                    {photo.verdict !== "left" && <span className={styles.label}>{priceLabel(photo)}</span>}
                </li>)}
            </ul>
            {!phone && looking}
        </div>}
        {preview && <span className={styles.preview} data-below={compact || undefined} style={{ left: preview.left, top: preview.top }} aria-hidden="true">
            <img src={preview.image} alt="" referrerPolicy="no-referrer" decoding="async" onError={event => fallBack(event.currentTarget, preview.original)} />
            {preview.note && <span className={styles.previewNote}>{preview.note}</span>}
        </span>}
        <button type="button" className={styles.stop} data-fold-fade onClick={onStop}>{hasPicks ? "Stop checking" : "Stop and show what's found"}</button>
        {phone && <button ref={sizeButton} type="button" className={styles.size} data-fold-fade aria-label="Minimize progress" onClick={() => resize(true)}><SizeIcon to="small" />Minimize</button>}
    </div>;
    return !phone ? whole : <div className={styles.phone} data-search-progress>
        {small ? slim : whole}
        {!hasPicks && photos.length > 0 && <div className={`${styles.panel} ${styles.details}`} data-graded={graded || undefined}>
            {funnel}
            <div className={styles.inspection}>{looking}</div>
        </div>}
    </div>;
}
