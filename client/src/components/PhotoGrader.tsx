import { useEffect, useRef, useState, type DragEvent, type ReactNode } from "react";
import { ApiRequestError, fetchPhotoGradeAllowance, gradeCardPhotos, savePhotoGradeCorrection,
    type PhotoGradeAllowance, type PhotoGradeResult } from "../api";
import { BLOCKING, ISSUE_TEXT, UPLOAD_ISSUE_TEXT, canScanCards, imageFiles, liveCameraAvailable, photoFromFile, type CardPhoto } from "../photo-capture.ts";
import { CONDITION_CODES, CONDITION_NAMES, MAX_CLOSE_UPS, type AreaSeverity, type ConditionCode, type PhotoProblem } from "../../../shared/photo-grade.ts";
import { CameraCapture } from "./CameraCapture";
import { ScanValue } from "./ScanValue";
import type { FindCheaper } from "./CardValue";
import styles from "./PhotoGrader.module.css";

type Side = "front" | "back";
/** Which photo the camera or file picker fills: the front, the back, or a close-up by index (one past the end adds a new one). */
type Target = Side | number;
const STEPS = ["Checking the photos", "Reading the card", "Looking at the corners", "Running along the edges", "Scanning the surface", "Measuring the centering"];
const AREA_NAMES = { corners: "Corners", edges: "Edges", surface: "Surface", centering: "Centering" } as const;
const SEVERITY: Record<AreaSeverity, { label: string; tone: string }> = {
    "none-visible": { label: "Clean", tone: "clean" }, minor: { label: "Minor wear", tone: "minor" }, moderate: { label: "Moderate wear", tone: "moderate" },
    major: { label: "Major", tone: "major" }, unassessable: { label: "Not visible", tone: "unknown" },
};
const PROBLEM_TEXT: Record<PhotoProblem, string> = {
    blurry: "Blurry", glare: "Glare", "too-dark": "Too dark", "too-far": "Too far away", cropped: "Card cut off", angled: "Shot at an angle",
    "not-a-card": "No card found", "multiple-cards": "More than one card", "in-thick-holder": "Thick holder hides edges", "wrong-side": "Front and back swapped",
};

const formatCgc = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(1);
const targetName = (target: Target) => typeof target === "number" ? `close-up ${target + 1}` : target;
const capitalized = (text: string) => text[0].toUpperCase() + text.slice(1);
const PASTE_KEYS = typeof navigator !== "undefined" && /mac|iphone|ipad/i.test(navigator.platform || navigator.userAgent) ? "⌘V" : "Ctrl+V";

/** A drop target: highlights while files are dragged over it and hands over the image files dropped on it. */
function useDrop(onFiles: (files: File[]) => void, enabled = true) {
    const [over, setOver] = useState(false);
    if (!enabled) return { over: false, handlers: {} };
    const carriesFiles = (event: DragEvent) => [...event.dataTransfer.types].includes("Files");
    return { over, handlers: {
        onDragEnter: (event: DragEvent) => { if (carriesFiles(event)) { event.preventDefault(); setOver(true); } },
        onDragOver: (event: DragEvent) => { if (carriesFiles(event)) { event.preventDefault(); event.dataTransfer.dropEffect = "copy"; } },
        onDragLeave: (event: DragEvent) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false); },
        onDrop: (event: DragEvent) => {
            if (!carriesFiles(event)) return;
            event.preventDefault(); event.stopPropagation(); setOver(false);
            onFiles(imageFiles(event.dataTransfer.files));
        },
    } };
}

function allowanceText(allowance: PhotoGradeAllowance | null): string | null {
    if (!allowance) return null;
    if (allowance.unlimited) return "Unlimited photo grades";
    if (allowance.gradesLeft > 0) return `${allowance.gradesLeft} photo grade${allowance.gradesLeft === 1 ? "" : "s"} left`;
    if (allowance.canOpenPack) return `Your next grade uses 1 search for ${allowance.gradesPerSearch} photo grades`;
    return "No photo grades left today. More at midnight Central.";
}

export function PhotoGrader({ onFindCheaper }: { onFindCheaper?: FindCheaper } = {}) {
    const [photos, setPhotos] = useState<Partial<Record<Side, CardPhoto>>>({});
    const [closeUps, setCloseUps] = useState<CardPhoto[]>([]);
    const [camera, setCamera] = useState<Target | null>(null);
    const [phase, setPhase] = useState<"capture" | "grading" | "result">("capture");
    const [result, setResult] = useState<PhotoGradeResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [allowance, setAllowance] = useState<PhotoGradeAllowance | null>(null);
    const [acceptIssues, setAcceptIssues] = useState(false);
    const fileInput = useRef<HTMLInputElement>(null), cameraInput = useRef<HTMLInputElement>(null);
    const pending = useRef<Target>("front");
    const abort = useRef<AbortController | null>(null);
    // Phones and tablets shoot with the camera; a computer drops, pastes or picks files.
    const [desktop] = useState(() => !canScanCards());

    useEffect(() => {
        const controller = new AbortController();
        fetchPhotoGradeAllowance(controller.signal).then(setAllowance, () => {});
        return () => { controller.abort(); abort.current?.abort(); };
    }, []);

    function takePhoto(target: Target) {
        if (desktop) { upload(target); return; }
        pending.current = target; setError(null);
        if (liveCameraAvailable()) setCamera(target);
        else cameraInput.current?.click();
    }
    function upload(target: Target) {
        pending.current = target; setError(null);
        if (fileInput.current) fileInput.current.multiple = typeof target === "number" && target >= closeUps.length;
        fileInput.current?.click();
    }
    function keep(target: Target, added: CardPhoto[]) {
        if (typeof target === "number") setCloseUps(current => {
            const next = [...current];
            next.splice(target, target < current.length ? 1 : 0, ...added);
            return next.slice(0, MAX_CLOSE_UPS);
        });
        else setPhotos(current => ({ ...current, [target]: added[0] }));
        setAcceptIssues(false); setCamera(null);
        if (phase === "result") { setPhase("capture"); setResult(null); }
    }
    async function picked(files: FileList | null) {
        const chosen = [...files ?? []];
        if (fileInput.current) fileInput.current.value = "";
        if (cameraInput.current) cameraInput.current.value = "";
        await place(chosen, pending.current);
    }
    /** Puts files into one photo, or (with no target) fills the empty places in order: front, back, then close-ups. */
    async function place(files: File[], target?: Target) {
        if (!files.length) { setError("Drop a photo: a JPEG, PNG or HEIC image."); return; }
        setError(null);
        let photosIn: CardPhoto[];
        try { photosIn = await Promise.all(files.slice(0, 2 + MAX_CLOSE_UPS).map(photoFromFile)); }
        catch (reason) { setError(reason instanceof Error ? reason.message : "That photo couldn't be opened."); return; }
        if (target !== undefined) {
            const room = typeof target === "number" && target >= closeUps.length ? MAX_CLOSE_UPS - closeUps.length : 1;
            keep(target, photosIn.slice(0, room));
            if (photosIn.length > room) setError(room === 1 ? "Only the first photo was used here." : `Up to ${MAX_CLOSE_UPS} close-ups; the extra photos were left out.`);
            return;
        }
        const queue = [...photosIn];
        if (!photos.front && queue.length) keep("front", [queue.shift()!]);
        if (!photos.back && queue.length) keep("back", [queue.shift()!]);
        if (queue.length) {
            const room = MAX_CLOSE_UPS - closeUps.length;
            if (room > 0) keep(closeUps.length, queue.slice(0, room));
            if (queue.length > room) setError(`Up to ${MAX_CLOSE_UPS} close-ups; the extra photos were left out.`);
        }
    }
    // On a computer: paste a photo with Ctrl+V, and a photo dropped anywhere on the page goes to the next empty place.
    const placeRef = useRef(place);
    placeRef.current = place;
    useEffect(() => {
        if (!desktop || phase !== "capture") return;
        const paste = (event: ClipboardEvent) => {
            const target = event.target as HTMLElement | null;
            if (target?.closest("input, textarea, [contenteditable]")) return;
            const files = imageFiles(event.clipboardData?.items);
            if (!files.length) return;
            event.preventDefault();
            void placeRef.current(files);
        };
        const hasFiles = (event: globalThis.DragEvent) => [...event.dataTransfer?.types ?? []].includes("Files");
        const over = (event: globalThis.DragEvent) => { if (hasFiles(event)) event.preventDefault(); };
        const drop = (event: globalThis.DragEvent) => {
            if (!hasFiles(event)) return;
            event.preventDefault();
            void placeRef.current(imageFiles(event.dataTransfer?.files));
        };
        window.addEventListener("paste", paste);
        window.addEventListener("dragover", over);
        window.addEventListener("drop", drop);
        return () => { window.removeEventListener("paste", paste); window.removeEventListener("dragover", over); window.removeEventListener("drop", drop); };
    }, [desktop, phase]);

    const issues = [...(["front", "back"] as const).flatMap(side => (photos[side]?.issues ?? []).map(issue => ({ target: side as Target, issue }))),
        // Close-ups are meant to be tight and partial, so only darkness and blur count there.
        ...closeUps.flatMap((photo, index) => photo.issues.filter(issue => issue === "too-dark" || issue === "blurry").map(issue => ({ target: index as Target, issue })))];
    // A soft close-up is only a warning: the whole-card photos carry the grade.
    const blocking = issues.filter(item => BLOCKING.includes(item.issue) && !(typeof item.target === "number" && item.issue === "blurry"));
    async function grade() {
        if (!photos.front) return;
        abort.current?.abort();
        const controller = abort.current = new AbortController();
        setPhase("grading"); setError(null);
        try {
            const graded = await gradeCardPhotos({ front: photos.front.dataUrl, ...(photos.back && { back: photos.back.dataUrl }),
                ...(closeUps.length && { closeUps: closeUps.map(photo => photo.dataUrl) }) }, controller.signal);
            setResult(graded); setPhase("result");
            if (graded.allowance) setAllowance(graded.allowance);
        } catch (reason) {
            if (controller.signal.aborted) return;
            setPhase("capture");
            setError(reason instanceof ApiRequestError || reason instanceof Error ? reason.message : "The grade couldn't finish. Try again.");
        }
    }
    function startOver() { abort.current?.abort(); setPhotos({}); setCloseUps([]); setResult(null); setPhase("capture"); setError(null); setAcceptIssues(false); }
    /** The photo the grader asked to retake, by its number in the order sent: front, back if any, then close-ups. */
    function retakeTarget(photo: number): Target {
        if (photo <= 1) return "front";
        if (photos.back && photo === 2) return "back";
        return Math.min(closeUps.length - 1, photo - (photos.back ? 3 : 2));
    }

    return <section className={styles.grader} aria-labelledby="grader-title">
        <input ref={fileInput} type="file" accept="image/*" hidden onChange={event => void picked(event.target.files)} />
        <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={event => void picked(event.target.files)} />
        {camera !== null && <CameraCapture side={typeof camera === "number" ? "close-up" : camera} onCapture={photo => keep(camera, [photo])} onCancel={() => setCamera(null)}
            onUpload={() => { const target = camera; setCamera(null); upload(target); }} />}

        {phase === "result" && result ? <Result onFindCheaper={onFindCheaper} result={result} front={photos.front} retakeName={photo => targetName(retakeTarget(photo))}
            onRetake={photo => takePhoto(retakeTarget(photo))} onAgain={startOver} />
        : phase === "grading" ? <Grading photo={photos.front} count={1 + (photos.back ? 1 : 0) + closeUps.length} onCancel={() => { abort.current?.abort(); setPhase("capture"); }} />
        : <>
            <header className={styles.intro}>
                <h2 id="grader-title" className={styles.title}>Grade a card</h2>
                <p className={styles.lede}>Photograph your card for estimated PSA and CGC grades, its condition, what's holding it back, and what it's worth.</p>
            </header>
            <ul className={styles.tips} aria-label="For the best grade">
                <Tip icon="frame">Fill the frame</Tip><Tip icon="flat">Lay it flat</Tip><Tip icon="glare">No glare</Tip><Tip icon="light">Bright, even light</Tip>
            </ul>
            <div className={styles.slots}>
                {(["front", "back"] as const).map(side => <Slot key={side} side={side} photo={photos[side]} desktop={desktop} onTake={() => takePhoto(side)} onUpload={() => upload(side)}
                    onFiles={files => void place(files, side)} onRemove={side === "back" ? () => setPhotos(current => ({ front: current.front })) : undefined} />)}
            </div>
            {desktop && <p className={styles.dropHint}>Drop several photos at once and they fill in order: front, back, then close-ups. Or paste one with {PASTE_KEYS}.</p>}
            <div className={styles.closeUps}>
                <div className={styles.closeUpsHead}>
                    <h3>Close-ups <span>{closeUps.length ? `${closeUps.length} of ${MAX_CLOSE_UPS}` : "optional"}</span></h3>
                    <p>Add shots of the corners, edges or anything you're unsure about. More angles, a surer grade.</p>
                </div>
                <ul className={styles.closeUpGrid}>
                    {closeUps.map((photo, index) => <CloseUpTile key={photo.dataUrl.slice(-40) + index} desktop={desktop} onFiles={files => void place(files, index)}
                        issue={photo.issues.includes("too-dark")}>
                        <button type="button" className={styles.closeUpPhoto} onClick={() => takePhoto(index)} aria-label={`${desktop ? "Replace" : "Retake"} close-up ${index + 1}`}><img src={photo.dataUrl} alt="" /></button>
                        <button type="button" className={styles.closeUpRemove} onClick={() => setCloseUps(current => current.filter((_, at) => at !== index))} aria-label={`Remove close-up ${index + 1}`}>
                            <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true"><path d="M3 3l6 6M9 3L3 9" /></svg>
                        </button>
                    </CloseUpTile>)}
                    {closeUps.length < MAX_CLOSE_UPS && <CloseUpTile desktop={desktop} onFiles={files => void place(files, closeUps.length)} adding>
                        <button type="button" className={styles.addCloseUp} onClick={() => desktop ? upload(closeUps.length) : takePhoto(closeUps.length)}
                            aria-label={desktop ? "Add close-ups: drop photos here or click to choose" : "Add a close-up"}>
                            {desktop ? <UploadIcon size={20} /> : <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>}
                            <span>{desktop ? "Drop or add" : "Add"}</span>
                        </button>
                    </CloseUpTile>}
                </ul>
                {!desktop && closeUps.length < MAX_CLOSE_UPS && <button type="button" className={styles.link} onClick={() => upload(closeUps.length)}>Add close-ups from library</button>}
            </div>
            {issues.length > 0 && <div className={styles.issues} role="status">
                {issues.map(({ target, issue }) => <p key={`${target}-${issue}`} className={styles.issue} data-blocking={blocking.some(item => item.target === target && item.issue === issue) || undefined}>
                    <span className={styles.issueMark} aria-hidden="true">▲</span><span><strong>{capitalized(targetName(target))}:</strong> {(desktop ? UPLOAD_ISSUE_TEXT : ISSUE_TEXT)[issue]}</span>
                </p>)}
            </div>}
            {error && <p className={styles.error} role="alert"><span aria-hidden="true">✕</span> {error}</p>}
            <div className={styles.actions}>
                {blocking.length > 0 && !acceptIssues
                    ? <>
                        <button type="button" className={styles.primary} onClick={() => takePhoto(blocking[0].target)}>Retake {targetName(blocking[0].target)}</button>
                        <button type="button" className={styles.quiet} onClick={() => setAcceptIssues(true)}>Grade it anyway</button>
                    </>
                    : <button type="button" className={styles.primary} disabled={!photos.front || allowance?.canOpenPack === false && allowance.gradesLeft === 0 && !allowance.unlimited}
                        onClick={() => void grade()}>{photos.front ? "Grade card" : "Add a front photo to grade"}</button>}
                {allowanceText(allowance) && <p className={styles.allowance}>{allowanceText(allowance)}</p>}
                <p className={styles.disclosure}>Photos you grade are kept to improve Pokescout's grading.</p>
            </div>
        </>}
    </section>;
}

function Tip({ icon, children }: { icon: "frame" | "flat" | "glare" | "light"; children: ReactNode }) {
    const paths = {
        frame: <><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3" /><rect x="8.5" y="7" width="7" height="10" rx="1" /></>,
        flat: <><path d="M3 17h18" /><path d="M6 14l2-6h8l2 6z" /></>,
        glare: <><rect x="7" y="4" width="10" height="16" rx="1.5" /><path d="M4 4l16 16" /></>,
        light: <><circle cx="12" cy="12" r="4" /><path d="M12 3v2M12 19v2M3 12h2M19 12h2M5.6 5.6l1.4 1.4M17 17l1.4 1.4M5.6 18.4L7 17M17 7l1.4-1.4" /></>,
    };
    return <li className={styles.tip}><svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">{paths[icon]}</svg><span>{children}</span></li>;
}

function UploadIcon({ size = 30 }: { size?: number }) {
    return <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden="true"><path d="M12 15V4M7.5 8.5L12 4l4.5 4.5" /><path d="M4 14v4.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V14" /></svg>;
}

function CloseUpTile({ desktop, onFiles, issue, adding, children }: { desktop: boolean; onFiles: (files: File[]) => void; issue?: boolean; adding?: boolean; children: ReactNode }) {
    const drop = useDrop(onFiles, desktop);
    return <li className={styles.closeUp} data-issue={issue || undefined} data-adding={adding || undefined} data-over={drop.over || undefined} {...drop.handlers}>{children}</li>;
}

function Slot({ side, photo, desktop, onTake, onUpload, onFiles, onRemove }: {
    side: Side; photo?: CardPhoto; desktop: boolean; onTake: () => void; onUpload: () => void; onFiles: (files: File[]) => void; onRemove?: () => void;
}) {
    const name = side === "front" ? "Front" : "Back";
    const drop = useDrop(onFiles, desktop);
    const need = side === "front" ? "Required" : "Optional, for a fuller grade";
    return <div className={styles.slot}>
        {photo
            ? <div className={styles.thumb} data-issue={photo.issues.some(issue => BLOCKING.includes(issue)) || undefined} data-over={drop.over || undefined} {...drop.handlers}>
                <img src={photo.dataUrl} alt={`${name} of your card`} />
                <button type="button" className={styles.retake} onClick={onTake}>{desktop ? "Replace" : "Retake"}</button>
                {drop.over && <span className={styles.dropOver} aria-hidden="true"><UploadIcon size={26} />Drop to replace</span>}
            </div>
            : <button type="button" className={styles.empty} onClick={onTake} data-side={side} data-over={drop.over || undefined} {...drop.handlers}
                aria-label={desktop ? `${name} photo, ${need.toLowerCase()}: drop a photo here or click to choose one` : undefined}>
                {desktop ? <UploadIcon /> : <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M4 8h3l1.5-2h7L17 8h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>}
                <span className={styles.emptyName}>{name}</span>
                {desktop && <span className={styles.emptyAction}>{drop.over ? "Drop it here" : <>Drag a photo here or <u>choose a file</u></>}</span>}
                <span className={styles.emptyHint}>{need}</span>
            </button>}
        {(!desktop || photo && onRemove) && <div className={styles.slotLinks}>
            {!desktop && <button type="button" className={styles.link} onClick={onUpload}>{photo ? "Replace from library" : "Upload instead"}</button>}
            {photo && onRemove && <button type="button" className={styles.link} onClick={onRemove}>Remove</button>}
        </div>}
    </div>;
}

function Grading({ photo, count, onCancel }: { photo?: CardPhoto; count: number; onCancel: () => void }) {
    const [step, setStep] = useState(0);
    useEffect(() => {
        const timer = setInterval(() => setStep(index => Math.min(STEPS.length - 1, index + 1)), 2600);
        return () => clearInterval(timer);
    }, []);
    return <div className={styles.grading}>
        <div className={styles.scan}>{photo && <img src={photo.dataUrl} alt="" />}<span className={styles.beam} aria-hidden="true" /></div>
        <p className={styles.step} aria-live="polite" key={step}>{STEPS[step]}</p>
        {count > 1 && <p className={styles.fine}>Reading all {count} photos</p>}
        <ol className={styles.progress} aria-hidden="true">{STEPS.map((_, index) => <li key={index} data-done={index <= step || undefined} />)}</ol>
        <button type="button" className={styles.quiet} onClick={onCancel}>Cancel</button>
    </div>;
}

function Result({ result, front, retakeName, onRetake, onAgain, onFindCheaper }: {
    result: PhotoGradeResult; front?: CardPhoto; retakeName: (photo: number) => string; onRetake: (photo: number) => void; onAgain: () => void; onFindCheaper?: FindCheaper;
}) {
    const retakePhoto = result.retake?.photo ?? 1, retakeLabel = retakeName(retakePhoto);
    const heading = useRef<HTMLHeadingElement>(null);
    useEffect(() => { heading.current?.focus(); }, [result.id]);
    const cardLine = result.card && [result.card.name, result.card.number, result.card.set].filter(Boolean).join(" · ");
    if (result.status !== "graded") return <div className={styles.retakeView}>
        <span className={styles.retakeMark} aria-hidden="true">▲</span>
        <h2 className={styles.title} tabIndex={-1} ref={heading}>{result.status === "retake" ? `Let's retake the ${retakeLabel}` : "We couldn't grade this one"}</h2>
        <p className={styles.lede}>{result.status === "retake" ? result.retake?.advice ?? result.summary : result.summary}</p>
        {result.status === "ungradable" && result.retake && <p className={styles.issue}><span className={styles.issueMark} aria-hidden="true">▲</span><span>{result.retake.advice}</span></p>}
        {result.retake && result.retake.problems.length > 0 && <ul className={styles.chips}>{result.retake.problems.map(problem => <li key={problem}>{PROBLEM_TEXT[problem]}</li>)}</ul>}
        <p className={styles.fine}>You weren't charged for this.</p>
        <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={() => onRetake(retakePhoto)}>Retake {retakeLabel}</button>
            <button type="button" className={styles.quiet} onClick={onAgain}>Start over</button>
        </div>
    </div>;
    return <div className={styles.result}>
        <div className={styles.hero}>
            {front && <img className={styles.heroPhoto} src={front.dataUrl} alt="Your card" />}
            <div className={styles.heroText}>
                <p className={styles.eyebrow}>Estimated grade</p>
                <h2 className={styles.cardName} tabIndex={-1} ref={heading}>{cardLine || "Your card"}</h2>
                <div className={styles.grades}>
                    <Grade company="PSA" value={result.psa === null ? "–" : String(result.psa)} />
                    <Grade company="CGC" value={result.cgc === null ? "–" : formatCgc(result.cgc)} />
                </div>
                <div className={styles.meta}>
                    {result.condition && <span className={styles.condition}><strong>{result.condition}</strong> {CONDITION_NAMES[result.condition]}</span>}
                    <Confidence level={result.confidence} />
                </div>
            </div>
        </div>
        {result.card?.name && <ScanValue result={result} onFindCheaper={onFindCheaper} />}
        <p className={styles.summary}>{result.summary}</p>
        <ul className={styles.areas}>
            {result.areas.map(area => {
                const severity = area.severity ? SEVERITY[area.severity] : null;
                return <li key={area.area} className={styles.area}>
                    <div className={styles.areaHead}><h3>{AREA_NAMES[area.area]}</h3>
                        <span className={styles.severity} data-tone={severity?.tone ?? "unknown"}>{severity?.label ?? "No notes"}</span></div>
                    {area.notes.length > 0 && <ul className={styles.notes}>{area.notes.map(note => <li key={note}>{note}</li>)}</ul>}
                </li>;
            })}
        </ul>
        <p className={styles.fine}>An estimate from your photos, not an official PSA or CGC grade.{result.reused ? " These photos were graded before, so this one was free." : ""}
            {result.costUsd !== null && ` AI cost ${result.costUsd < 0.01 ? `${(result.costUsd * 100).toFixed(2)}¢` : `$${result.costUsd.toFixed(3)}`}.`}</p>
        {result.savedForTraining && <Training id={result.id} />}
        <div className={styles.actions}><button type="button" className={styles.primary} onClick={onAgain}>Grade another card</button></div>
    </div>;
}

function Grade({ company, value }: { company: string; value: string }) {
    return <div className={styles.grade}><span className={styles.company}>{company}</span><span className={styles.gradeValue}>{value}</span></div>;
}

function Confidence({ level }: { level: "high" | "medium" | "low" }) {
    const filled = { low: 1, medium: 2, high: 3 }[level];
    return <span className={styles.confidence}><span className={styles.bars} aria-hidden="true">{[1, 2, 3].map(bar => <i key={bar} data-on={bar <= filled || undefined} />)}</span>
        {level[0].toUpperCase() + level.slice(1)} confidence</span>;
}

/** A saved grade: the owner can say what it really is, which becomes a training label. */
function Training({ id }: { id: string }) {
    const [state, setState] = useState<"idle" | "saving" | "saved">("idle");
    const [error, setError] = useState<string | null>(null);
    const [psa, setPsa] = useState(""), [cgc, setCgc] = useState(""), [condition, setCondition] = useState(""), [note, setNote] = useState("");
    async function save() {
        setState("saving"); setError(null);
        try {
            await savePhotoGradeCorrection(id, { psa: psa ? Number(psa) : null, cgc: cgc ? Number(cgc) : null, condition: (condition || null) as ConditionCode | null, note });
            setState("saved");
        } catch (reason) { setState("idle"); setError(reason instanceof Error ? reason.message : "The correction couldn't be saved."); }
    }
    return <details className={styles.training}>
        <summary><span><strong>Know the real grade?</strong> Tell us and the grader learns from it.</span></summary>
        {state === "saved" ? <p className={styles.fine} role="status">Thanks. Your correction was saved with these photos.</p> : <div className={styles.correction}>
            <label>PSA<select value={psa} onChange={event => setPsa(event.target.value)}><option value="">–</option>
                {Array.from({ length: 10 }, (_, index) => 10 - index).map(value => <option key={value} value={value}>{value}</option>)}</select></label>
            <label>CGC<select value={cgc} onChange={event => setCgc(event.target.value)}><option value="">–</option>
                {Array.from({ length: 19 }, (_, index) => 10 - index / 2).map(value => <option key={value} value={value}>{formatCgc(value)}</option>)}</select></label>
            <label>Condition<select value={condition} onChange={event => setCondition(event.target.value)}><option value="">–</option>
                {CONDITION_CODES.map(code => <option key={code} value={code}>{CONDITION_NAMES[code]}</option>)}</select></label>
            <label className={styles.noteField}>Note<input value={note} maxLength={500} placeholder="Graded PSA 8 in 2025, small edge nick…" onChange={event => setNote(event.target.value)} /></label>
            <div className={styles.trainingActions}>
                <button type="button" className={styles.secondary} disabled={state === "saving" || !psa && !cgc && !condition && !note.trim()} onClick={() => void save()}>Save correction</button>
            </div>
        </div>}
        {error && <p className={styles.error} role="alert"><span aria-hidden="true">✕</span> {error}</p>}
    </details>;
}
