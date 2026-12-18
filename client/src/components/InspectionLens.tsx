import type { CSSProperties } from "react";
import type { CheckedPhoto, InspectedArea, Look } from "../search-progress-view.ts";
import { useTicker } from "../motion.ts";
import styles from "./InspectionLens.module.css";

// The live inspection lens: the newest card under review, enlarged, with a scan line in the stage color and markers on
// the parts of the card the current check reads. The AI reads the photos in one pass, so while it works the list says
// which part the marker is on and never claims a part is finished; real AI findings replace it once the check returns.
type Spot = [x: number, y: number];
interface Area { key: string; name: string; spots: Spot[] }
const PLANS: Record<Look, { title: string; stage: string; areas: Area[] }> = {
    identity: { title: "Confirming the card", stage: "var(--stage-confirm)", areas: [
        { key: "name", name: "Name", spots: [[28, 7]] }, { key: "set", name: "Set symbol", spots: [[86, 56]] },
        { key: "number", name: "Number", spots: [[86, 93]] }, { key: "edition", name: "Edition", spots: [[11, 56]] }] },
    condition: { title: "Checking condition", stage: "var(--stage-condition)", areas: [
        { key: "corners", name: "Corners", spots: [[8, 5], [92, 5], [8, 95], [92, 95]] }, { key: "edges", name: "Edges", spots: [[50, 3], [97, 50], [50, 97], [3, 50]] },
        { key: "centering", name: "Centering", spots: [[50, 50]] }, { key: "surface", name: "Surface", spots: [[34, 28], [66, 40]] }] },
    label: { title: "Reading the label", stage: "var(--stage-confirm)", areas: [
        { key: "grader", name: "Grader", spots: [[22, 9]] }, { key: "grade", name: "Grade", spots: [[80, 9]] }, { key: "card", name: "Card", spots: [[50, 55]] }] },
};

export function InspectionLens({ photo, src, reviewing, onError }: { photo: CheckedPhoto; src: string; reviewing: number; onError: (image: HTMLImageElement) => void }) {
    const plan = PLANS[photo.look];
    const busy = photo.verdict === "busy";
    const step = useTicker(busy, 1500) % plan.areas.length;
    const finding = (area: Area) => photo.findings?.[area.key as InspectedArea];
    return <aside className={styles.lens} data-verdict={photo.verdict} style={{ "--stage": plan.stage } as CSSProperties} aria-label="Inspection lens">
        <p className={styles.head}><span className={styles.title}>{busy ? plan.title : "Last checked"}</span>{reviewing > 1 && <span>{reviewing} under review</span>}</p>
        <div className={styles.body}>
            <div className={styles.card}>
                <img key={photo.id} src={src} alt="" referrerPolicy="no-referrer" decoding="async" onError={event => onError(event.currentTarget)} />
                {busy && <><span className={styles.scan} />
                    {plan.areas.map((area, index) => area.spots.map(([x, y]) =>
                        <span key={`${area.key}${x}${y}`} className={styles.marker} data-on={index === step || undefined} style={{ left: `${x}%`, top: `${y}%` }} />))}</>}
            </div>
            <ul className={styles.areas}>
                {busy ? plan.areas.map((area, index) => <li key={area.key} data-state={index === step ? "reading" : "waiting"}>
                    <span aria-hidden="true">{index === step ? "◌" : "○"}</span>{area.name}{index === step && <small>reading…</small>}</li>)
                    : photo.findings ? plan.areas.filter(finding).map(area => <li key={area.key} data-state="read"><span aria-hidden="true">✓</span>{area.name}<small>{finding(area)}</small></li>)
                    : <li data-state="verdict">{photo.note ?? (photo.verdict === "pass" ? "Your card" : "Set aside")}</li>}
            </ul>
        </div>
        {photo.title && <p className={styles.caption}>{photo.title}</p>}
    </aside>;
}
