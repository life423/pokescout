import { useState, type DragEvent } from "react";
import { capturePlan, type ShotKind } from "../../../../shared/scanner/capture-plan.ts";
import { imageFiles } from "../../photo-capture.ts";
import { CheckIcon } from "./icons.tsx";
import { RemovedPhoto, RemovePhoto } from "./RemovePhoto.tsx";
import styles from "./GradeGuide.module.css";

/** One line on how to take each photo, written for the page (the viewfinder has its own tips). */
const HOW: Partial<Record<ShotKind, string>> = {
    front: "Whole card, flat, filling the frame",
    back: "Turn it over, same framing",
    "corner-top-left": "Get close: the corner fills the screen",
    "corner-top-right": "Same, top right",
    "corner-bottom-left": "Same, bottom left",
    "corner-bottom-right": "Same, bottom right",
    tilt: "Tilt under a light until the foil shines",
};
/** The guide in three groups, so it's plain that the close-ups are of the front's corners. */
const GROUPS: { title: string; note?: string; kinds: (step: { kind: ShotKind }) => boolean }[] = [
    { title: "Whole card", kinds: step => step.kind === "front" || step.kind === "back" },
    { title: "Front corners, up close", note: "Card face up, like photo 1.", kinds: step => step.kind.startsWith("corner-") },
    { title: "Holo shine", kinds: step => step.kind === "tilt" },
];
const DIAGRAM: Partial<Record<ShotKind, string>> = {
    front: "front", back: "back", "corner-top-left": "tl", "corner-top-right": "tr", "corner-bottom-left": "bl", "corner-bottom-right": "br", tilt: "tilt",
};
const STEPS = capturePlan({ holder: "none", holo: true }).map(step => ({ ...step,
    // In the guide the group heading says "front corners", so each corner needs only its place.
    title: step.kind === "tilt" ? "Tilt (holo cards)" : step.guide === "corner" ? step.shortLabel : step.title,
    spoken: step.title }));
export const GUIDE_STEPS: readonly ShotKind[] = STEPS.map(step => step.kind);

/**
 * The seven suggested photos as a numbered guide. The front and back are needed; each step shows a
 * small drawing of which part to shoot, and a thumbnail marked Added once taken. On a phone the
 * steps open the guided camera; on a computer they open the file picker, and photos can be dropped.
 */
export function PhotoGuide({ photos, camera, onStep, onStart, onUpload, onFiles, onRemove, removed, onRestore, ready = false, onGrade, gradeNote, generic }: {
    generic?: ReadonlySet<ShotKind>;
    /** Taken photos by step, as image URLs. */
    photos: Partial<Record<ShotKind, string>>;
    /** True on a phone or tablet with a camera: steps say Take and the main button starts the guide. */
    camera: boolean;
    onRemove?: (kind: ShotKind) => void;
    /** The photo taken away last, which Undo puts back. */
    removed?: ShotKind;
    onRestore?: () => void;
    onStep: (kind: ShotKind) => void;
    /** The main button: start (or continue) the guided camera on a phone, choose photos on a computer. */
    onStart: () => void;
    /** The front and back are ready, so grading is the main button and this guide's own button goes quiet. */
    ready?: boolean;
    /** Given while the card can be graded: a Grade button here too, where the page's own one is far below. */
    onGrade?: () => void;
    /** What grading uses, e.g. "4 photo grades left". */
    gradeNote?: string | null;
    /** Phone only: pick from the library instead. */
    onUpload: () => void;
    /** Photos dropped or pasted on the guide, in no particular order; the page decides where they go. */
    onFiles: (files: File[]) => void;
}) {
    const taken = STEPS.filter(step => photos[step.kind]).length;
    const [over, setOver] = useState(false);
    const drop = camera ? {} : {
        onDragOver: (event: DragEvent) => { if ([...event.dataTransfer.types].includes("Files")) { event.preventDefault(); setOver(true); } },
        onDragLeave: (event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); },
        onDrop: (event: DragEvent) => { event.preventDefault(); setOver(false); onFiles(imageFiles(event.dataTransfer.files)); },
    };
    return <section className={styles.card} aria-labelledby="photo-guide-title" data-over={over || undefined} {...drop}>
        <div className={styles.cardHead}>
            <h2 id="photo-guide-title">Photo guide</h2>
            <span className={styles.count} aria-live="polite">{taken} of {STEPS.length} taken</span>
        </div>
        {!onGrade && <p className={styles.minimum}><strong>Minimum: front and back.</strong> The other {STEPS.length - 2} make the grade more accurate.</p>}
        <div className={styles.progress} aria-hidden="true">{STEPS.map(step => <i key={step.kind} data-done={photos[step.kind] ? true : undefined} />)}</div>
        <div className={styles.buttons}>
            {onGrade ? <>
                <button type="button" className={`${styles.primary} ${styles.stacked}`} onClick={onGrade}>Grade my card</button>
                {taken < STEPS.length && <button type="button" className={styles.secondary} onClick={onStart}>Add more photos</button>}
            </> : <>
                <button type="button" className={ready ? styles.secondary : styles.primary} onClick={onStart}>{camera ? taken ? "Continue the guide" : "Start the photo guide" : "Choose photos"}</button>
                {camera && <button type="button" className={styles.secondary} onClick={onUpload}>Upload instead</button>}
            </>}
        </div>
        {onGrade && gradeNote && <p className={`${styles.gradeNote} ${styles.stacked}`}>{gradeNote}</p>}
        {GROUPS.map(group => {
            const steps = STEPS.filter(group.kinds);
            const mixed = steps.some(step => generic?.has(step.kind));
            return steps.length > 0 && <div key={group.title} className={styles.group}>
                <h3 className={styles.groupTitle}>{mixed ? "Additional photos" : group.title}{!mixed && group.note && <span>{group.note}</span>}</h3>
                <ol className={styles.steps} start={STEPS.indexOf(steps[0]!) + 1}>
                    {steps.map(step => {
                        const index = STEPS.indexOf(step), photo = photos[step.kind];
                        const extra = generic?.has(step.kind) ? "Close-up " + (index - 1) : null;
                        return <li key={step.kind}>
                            <button type="button" className={styles.step} data-done={photo ? true : undefined} onClick={() => onStep(step.kind)}
                                aria-label={`${index + 1}. ${extra ?? step.spoken}${step.required && !photo ? ", needed" : ""}: ${photo ? "taken, retake it" : camera ? "take it" : "add it"}`}>
                                {photo ? <img className={styles.thumb} src={photo} alt="" /> : <span className={styles.diagram} data-part={extra ? undefined : DIAGRAM[step.kind]} aria-hidden="true" />}
                                <span>
                                    <span className={styles.stepName}>{index + 1}. {extra ?? (mixed ? step.spoken : step.title)}{step.required && !photo && <span className={styles.need}>Needed</span>}</span>
                                    {photo ? <span className={styles.added}><CheckIcon />Added</span> : <span className={styles.stepHow}>{extra ? "Show the same detail clearly" : HOW[step.kind]}</span>}
                                </span>
                                <span className={styles.stepAction}>{photo ? "Retake" : camera ? "Take" : "Add"}</span>
                            </button>
                            {photo && onRemove && <RemovePhoto name={extra ?? step.spoken} onRemove={() => onRemove(step.kind)} />}
                            {!photo && removed === step.kind && onRestore && <RemovedPhoto name={extra ?? step.spoken} onUndo={onRestore} />}
                        </li>;
                    })}
                </ol>
            </div>;
        })}
        {!camera && <p className={styles.dropHint}>Or drop photos anywhere on this card.</p>}
        <ul className={styles.tips} aria-label="Tips for good photos">
            <li><strong>Fill the frame</strong>Card edges near the guide</li>
            <li><strong>Lay it flat</strong>On a plain, dark surface</li>
            <li><strong>No glare</strong>Tilt away from lamps</li>
            <li><strong>Even light</strong>Bright, no hard shadows</li>
        </ul>
    </section>;
}
