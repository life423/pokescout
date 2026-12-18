import { useEffect, useRef, useState, type CSSProperties } from "react";
import { STAGES, STAGE_INDEX, type SearchStage } from "../search-stages.ts";
import styles from "./SearchProgress.module.css";

export type { SearchStage };
/** pass: still in the running; fail: set aside; unchecked: skipped. note is the calm hover reason. */
export interface CheckedPhoto { id: string; image: string; verdict: "busy" | "pass" | "fail" | "unchecked"; note?: string }

const HEADLINE: Record<SearchStage, string> = {
    understanding: "Finding your card in the catalog",
    searching: "Searching eBay for matching copies",
    reviewing: "Confirming each listing is your card",
    assessing: "Checking condition from the seller photos",
    refreshing: "Confirming current prices and shipping",
    comparing: "Choosing your best deals",
};

/** A number that rolls to its new value instead of jumping. */
function useRolling(value: number) {
    const [shown, setShown] = useState(value);
    const from = useRef(value);
    useEffect(() => {
        const start = performance.now(), origin = from.current;
        if (origin === value || matchMedia("(prefers-reduced-motion: reduce)").matches) { from.current = value; setShown(value); return; }
        let frame = 0;
        const tick = (now: number) => {
            const t = Math.min(1, (now - start) / 450), eased = 1 - (1 - t) ** 3;
            const next = Math.round(origin + (value - origin) * eased);
            from.current = next; setShown(next);
            if (t < 1) frame = requestAnimationFrame(tick);
        };
        frame = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(frame);
    }, [value]);
    return shown;
}

function Count({ value, label }: { value: number; label: string }) {
    const shown = useRolling(value);
    return <span className={styles.count}><strong>{shown.toLocaleString("en-US")}</strong>{label}</span>;
}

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

/** hasPicks: provisional picks are already shown below, so the panel says the search is still looking past them. */
export function SearchProgress({ graded, stage, found, planned, identified, matched, assessed, photos, hasPicks = false, onStop }: {
    graded: boolean; stage: SearchStage; found: number; planned: number; identified: number; matched: number; assessed: number; photos: CheckedPhoto[]; hasPicks?: boolean; onStop: () => void;
}) {
    const current = STAGE_INDEX[stage];
    const timeLeft = useTimeLeft(stage, planned, identified, matched, assessed, graded);
    const headline = hasPicks ? stage === "refreshing" || stage === "comparing" ? "Lowest verified price so far is below · confirming prices and shipping" : "Lowest verified price so far is below · still checking for a lower one"
        : graded && stage === "reviewing" ? "Checking labels, lowest prices first"
        : graded && stage === "searching" && found > 0 ? "Checking prices and shipping" : HEADLINE[stage];
    // Confirming and condition checks run side by side; confirming stays lit until it catches up.
    const stillConfirming = stage === "assessing" && identified < planned;
    const [preview, setPreview] = useState<{ image: string; left: number; note?: string } | null>(null);
    const show = (photo: CheckedPhoto, target: HTMLElement) => setPreview({ image: largerPhoto(photo.image), left: Math.max(100, target.offsetLeft + target.offsetWidth / 2),
        note: photo.verdict === "busy" ? "Checking photos" : photo.note });
    return <div className={styles.panel} data-has-picks={hasPicks || undefined}>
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
        </p>}
        {photos.length > 0 && <ul className={styles.sheet} aria-label="Seller photos being checked">
            {photos.map(photo => <li key={photo.id} data-verdict={photo.verdict} tabIndex={0} onMouseEnter={event => show(photo, event.currentTarget)} onFocus={event => show(photo, event.currentTarget)}
                onMouseLeave={() => setPreview(null)} onBlur={() => setPreview(null)} aria-label={photo.verdict === "busy" ? "Checking photos" : photo.note}><img src={photo.image} alt="" width="44" height="60" loading="lazy" decoding="async" referrerPolicy="no-referrer" /></li>)}
        </ul>}
        {preview && <span className={styles.preview} style={{ left: preview.left }} aria-hidden="true">
            <img src={preview.image} alt="" referrerPolicy="no-referrer" decoding="async" onError={event => { if (!event.currentTarget.dataset.fallback) { event.currentTarget.dataset.fallback = "1"; event.currentTarget.src = photos.find(photo => largerPhoto(photo.image) === preview.image)?.image ?? preview.image; } }} />
            {preview.note && <span className={styles.previewNote}>{preview.note}</span>}
        </span>}
        <button type="button" className={styles.stop} onClick={onStop}>{hasPicks ? "Stop checking" : "Stop and show what's found"}</button>
    </div>;
}
