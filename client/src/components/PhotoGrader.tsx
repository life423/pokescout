import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiRequestError, fetchPhotoGradeAllowance, gradeCardPhotos, savePhotoGradeCorrection, withdrawPhotoGradeTraining,
    type PhotoGradeAllowance, type PhotoGradeResult } from "../api";
import { BLOCKING, ISSUE_TEXT, liveCameraAvailable, photoFromFile, type CardPhoto } from "../photo-capture.ts";
import { CONDITION_CODES, CONDITION_NAMES, type AreaSeverity, type ConditionCode, type PhotoProblem } from "../../../shared/photo-grade.ts";
import { CameraCapture } from "./CameraCapture";
import styles from "./PhotoGrader.module.css";

type Side = "front" | "back";
const CONSENT_KEY = "pokescout:grade-training-consent";
const STEPS = ["Checking the photo", "Reading the card", "Looking at the corners", "Running along the edges", "Scanning the surface", "Measuring the centering"];
const AREA_NAMES = { corners: "Corners", edges: "Edges", surface: "Surface", centering: "Centering" } as const;
const SEVERITY: Record<AreaSeverity, { label: string; tone: string }> = {
    "none-visible": { label: "Clean", tone: "clean" }, minor: { label: "Minor wear", tone: "minor" }, moderate: { label: "Moderate wear", tone: "moderate" },
    major: { label: "Major", tone: "major" }, unassessable: { label: "Not visible", tone: "unknown" },
};
const PROBLEM_TEXT: Record<PhotoProblem, string> = {
    blurry: "Blurry", glare: "Glare", "too-dark": "Too dark", "too-far": "Too far away", cropped: "Card cut off", angled: "Shot at an angle",
    "not-a-card": "No card found", "multiple-cards": "More than one card", "in-thick-holder": "Thick holder hides edges", "wrong-side": "Front and back swapped",
};

const readConsent = () => { try { return localStorage.getItem(CONSENT_KEY) === "1"; } catch { return false; } };
const formatCgc = (value: number) => Number.isInteger(value) ? String(value) : value.toFixed(1);

function allowanceText(allowance: PhotoGradeAllowance | null): string | null {
    if (!allowance) return null;
    if (allowance.unlimited) return "Unlimited photo grades";
    if (allowance.gradesLeft > 0) return `${allowance.gradesLeft} photo grade${allowance.gradesLeft === 1 ? "" : "s"} left`;
    if (allowance.canOpenPack) return `Your next grade uses 1 search for ${allowance.gradesPerSearch} photo grades`;
    return "No photo grades left today. More at midnight Central.";
}

export function PhotoGrader() {
    const [photos, setPhotos] = useState<Partial<Record<Side, CardPhoto>>>({});
    const [camera, setCamera] = useState<Side | null>(null);
    const [phase, setPhase] = useState<"capture" | "grading" | "result">("capture");
    const [result, setResult] = useState<PhotoGradeResult | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [consent, setConsent] = useState(readConsent);
    const [allowance, setAllowance] = useState<PhotoGradeAllowance | null>(null);
    const [acceptIssues, setAcceptIssues] = useState(false);
    const fileInput = useRef<HTMLInputElement>(null), cameraInput = useRef<HTMLInputElement>(null);
    const pendingSide = useRef<Side>("front");
    const abort = useRef<AbortController | null>(null);

    useEffect(() => {
        const controller = new AbortController();
        fetchPhotoGradeAllowance(controller.signal).then(setAllowance, () => {});
        return () => { controller.abort(); abort.current?.abort(); };
    }, []);
    useEffect(() => { try { localStorage.setItem(CONSENT_KEY, consent ? "1" : "0"); } catch { /* remembered for this visit only */ } }, [consent]);

    function takePhoto(side: Side) {
        pendingSide.current = side; setError(null);
        if (liveCameraAvailable()) setCamera(side);
        else cameraInput.current?.click();
    }
    function upload(side: Side) { pendingSide.current = side; setError(null); fileInput.current?.click(); }
    function keep(side: Side, photo: CardPhoto) {
        setPhotos(current => ({ ...current, [side]: photo })); setAcceptIssues(false); setCamera(null);
        if (phase === "result") { setPhase("capture"); setResult(null); }
    }
    async function picked(files: FileList | null) {
        const file = files?.[0];
        if (fileInput.current) fileInput.current.value = "";
        if (cameraInput.current) cameraInput.current.value = "";
        if (!file) return;
        try { keep(pendingSide.current, await photoFromFile(file)); }
        catch (reason) { setError(reason instanceof Error ? reason.message : "That photo couldn't be opened."); }
    }

    const issues = (["front", "back"] as const).flatMap(side => (photos[side]?.issues ?? []).map(issue => ({ side, issue })));
    const blocking = issues.filter(item => BLOCKING.includes(item.issue));
    async function grade() {
        if (!photos.front) return;
        abort.current?.abort();
        const controller = abort.current = new AbortController();
        setPhase("grading"); setError(null);
        try {
            const graded = await gradeCardPhotos({ front: photos.front.dataUrl, ...(photos.back && { back: photos.back.dataUrl }) }, consent, controller.signal);
            setResult(graded); setPhase("result");
            if (graded.allowance) setAllowance(graded.allowance);
        } catch (reason) {
            if (controller.signal.aborted) return;
            setPhase("capture");
            setError(reason instanceof ApiRequestError || reason instanceof Error ? reason.message : "The grade couldn't finish. Try again.");
        }
    }
    function startOver() { abort.current?.abort(); setPhotos({}); setResult(null); setPhase("capture"); setError(null); setAcceptIssues(false); }

    return <section className={styles.grader} aria-labelledby="grader-title">
        <input ref={fileInput} type="file" accept="image/*" hidden onChange={event => void picked(event.target.files)} />
        <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={event => void picked(event.target.files)} />
        {camera && <CameraCapture side={camera} onCapture={photo => keep(camera, photo)} onCancel={() => setCamera(null)}
            onUpload={() => { const side = camera; setCamera(null); upload(side); }} />}

        {phase === "result" && result ? <Result result={result} front={photos.front} onRetake={side => takePhoto(side)} onAgain={startOver} />
        : phase === "grading" ? <Grading photo={photos.front} onCancel={() => { abort.current?.abort(); setPhase("capture"); }} />
        : <>
            <header className={styles.intro}>
                <h2 id="grader-title" className={styles.title}>Grade a card</h2>
                <p className={styles.lede}>Photograph your card for estimated PSA and CGC grades, its condition, and what's holding it back.</p>
            </header>
            <ul className={styles.tips} aria-label="For the best grade">
                <Tip icon="frame">Fill the frame</Tip><Tip icon="flat">Lay it flat</Tip><Tip icon="glare">No glare</Tip><Tip icon="light">Bright, even light</Tip>
            </ul>
            <div className={styles.slots}>
                {(["front", "back"] as const).map(side => <Slot key={side} side={side} photo={photos[side]} onTake={() => takePhoto(side)} onUpload={() => upload(side)}
                    onRemove={side === "back" ? () => setPhotos(current => ({ front: current.front })) : undefined} />)}
            </div>
            {issues.length > 0 && <div className={styles.issues} role="status">
                {issues.map(({ side, issue }) => <p key={side + issue} className={styles.issue} data-blocking={BLOCKING.includes(issue) || undefined}>
                    <span className={styles.issueMark} aria-hidden="true">▲</span><span><strong>{side === "front" ? "Front" : "Back"}:</strong> {ISSUE_TEXT[issue]}</span>
                </p>)}
            </div>}
            {error && <p className={styles.error} role="alert"><span aria-hidden="true">✕</span> {error}</p>}
            <label className={styles.consent}>
                <input type="checkbox" role="switch" checked={consent} onChange={event => setConsent(event.target.checked)} />
                <span className={styles.switch} aria-hidden="true" />
                <span className={styles.consentText}><strong>Help train the grader</strong>
                    <span>Save these photos, the result and any correction you make to improve Pokescout's grading. Off unless you turn it on; you can remove a saved grade later.</span></span>
            </label>
            <div className={styles.actions}>
                {blocking.length > 0 && !acceptIssues
                    ? <>
                        <button type="button" className={styles.primary} onClick={() => takePhoto(blocking[0].side)}>Retake {blocking[0].side}</button>
                        <button type="button" className={styles.quiet} onClick={() => setAcceptIssues(true)}>Grade it anyway</button>
                    </>
                    : <button type="button" className={styles.primary} disabled={!photos.front || allowance?.canOpenPack === false && allowance.gradesLeft === 0 && !allowance.unlimited}
                        onClick={() => void grade()}>{photos.front ? "Grade card" : "Add a front photo to grade"}</button>}
                {allowanceText(allowance) && <p className={styles.allowance}>{allowanceText(allowance)}</p>}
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

function Slot({ side, photo, onTake, onUpload, onRemove }: { side: Side; photo?: CardPhoto; onTake: () => void; onUpload: () => void; onRemove?: () => void }) {
    const name = side === "front" ? "Front" : "Back";
    return <div className={styles.slot}>
        {photo
            ? <div className={styles.thumb} data-issue={photo.issues.some(issue => BLOCKING.includes(issue)) || undefined}>
                <img src={photo.dataUrl} alt={`${name} of your card`} />
                <button type="button" className={styles.retake} onClick={onTake}>Retake</button>
            </div>
            : <button type="button" className={styles.empty} onClick={onTake} data-side={side}>
                <svg viewBox="0 0 24 24" width="30" height="30" aria-hidden="true"><path d="M4 8h3l1.5-2h7L17 8h3v11H4z" /><circle cx="12" cy="13" r="3.5" /></svg>
                <span className={styles.emptyName}>{name}</span><span className={styles.emptyHint}>{side === "front" ? "Required" : "Optional, for a fuller grade"}</span>
            </button>}
        <div className={styles.slotLinks}>
            <button type="button" className={styles.link} onClick={onUpload}>{photo ? "Replace from library" : "Upload instead"}</button>
            {photo && onRemove && <button type="button" className={styles.link} onClick={onRemove}>Remove</button>}
        </div>
    </div>;
}

function Grading({ photo, onCancel }: { photo?: CardPhoto; onCancel: () => void }) {
    const [step, setStep] = useState(0);
    useEffect(() => {
        const timer = setInterval(() => setStep(index => Math.min(STEPS.length - 1, index + 1)), 2600);
        return () => clearInterval(timer);
    }, []);
    return <div className={styles.grading}>
        <div className={styles.scan}>{photo && <img src={photo.dataUrl} alt="" />}<span className={styles.beam} aria-hidden="true" /></div>
        <p className={styles.step} aria-live="polite" key={step}>{STEPS[step]}</p>
        <ol className={styles.progress} aria-hidden="true">{STEPS.map((_, index) => <li key={index} data-done={index <= step || undefined} />)}</ol>
        <button type="button" className={styles.quiet} onClick={onCancel}>Cancel</button>
    </div>;
}

function Result({ result, front, onRetake, onAgain }: { result: PhotoGradeResult; front?: CardPhoto; onRetake: (side: Side) => void; onAgain: () => void }) {
    const heading = useRef<HTMLHeadingElement>(null);
    useEffect(() => { heading.current?.focus(); }, [result.id]);
    const cardLine = result.card && [result.card.name, result.card.number, result.card.set].filter(Boolean).join(" · ");
    if (result.status !== "graded") return <div className={styles.retakeView}>
        <span className={styles.retakeMark} aria-hidden="true">▲</span>
        <h2 className={styles.title} tabIndex={-1} ref={heading}>{result.status === "retake" ? `Let's retake the ${result.retake?.side ?? "front"}` : "We couldn't grade this one"}</h2>
        <p className={styles.lede}>{result.status === "retake" ? result.retake?.advice ?? result.summary : result.summary}</p>
        {result.status === "ungradable" && result.retake && <p className={styles.issue}><span className={styles.issueMark} aria-hidden="true">▲</span><span>{result.retake.advice}</span></p>}
        {result.retake && result.retake.problems.length > 0 && <ul className={styles.chips}>{result.retake.problems.map(problem => <li key={problem}>{PROBLEM_TEXT[problem]}</li>)}</ul>}
        <p className={styles.fine}>You weren't charged for this.</p>
        <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={() => onRetake(result.retake?.side ?? "front")}>Retake {result.retake?.side ?? "front"}</button>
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

/** A grade saved for training: the owner can say what it really is, or remove it. */
function Training({ id }: { id: string }) {
    const [state, setState] = useState<"idle" | "saving" | "saved" | "removed">("idle");
    const [error, setError] = useState<string | null>(null);
    const [psa, setPsa] = useState(""), [cgc, setCgc] = useState(""), [condition, setCondition] = useState(""), [note, setNote] = useState("");
    if (state === "removed") return <p className={styles.fine} role="status">Removed. Those photos are no longer kept.</p>;
    async function save() {
        setState("saving"); setError(null);
        try {
            await savePhotoGradeCorrection(id, { psa: psa ? Number(psa) : null, cgc: cgc ? Number(cgc) : null, condition: (condition || null) as ConditionCode | null, note });
            setState("saved");
        } catch (reason) { setState("idle"); setError(reason instanceof Error ? reason.message : "The correction couldn't be saved."); }
    }
    async function remove() {
        try { await withdrawPhotoGradeTraining(id); setState("removed"); }
        catch (reason) { setError(reason instanceof Error ? reason.message : "It couldn't be removed. Try again."); }
    }
    return <details className={styles.training}>
        <summary><span>Saved to help train the grader. <strong>Know the real grade?</strong></span></summary>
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
                <button type="button" className={styles.link} onClick={() => void remove()}>Remove my photos</button>
            </div>
        </div>}
        {error && <p className={styles.error} role="alert"><span aria-hidden="true">✕</span> {error}</p>}
    </details>;
}
