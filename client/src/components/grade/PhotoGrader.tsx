import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { entryState, pushEntry } from "../../back.ts";
import { useHold } from "../../update.ts";
import { fetchPhotoGradeAllowance, gradeCardPhotos, savePhotoGradeCorrection, type GradePhotos, type PhotoGradeAllowance, type PhotoGradeResult } from "../../api";
import { canScanCards, imageFiles } from "../../photo-capture.ts";
import { CONDITION_CODES, conditionName, CONDITION_NAMES, limitingArea, type AreaSeverity, type ConditionCode, type PhotoProblem } from "../../../../shared/photo-grade.ts";
import { conditionNote, mintWords, PHOTO_GRADES_SHOWN } from "../../../../shared/photo-grades.ts";
import { captureHint, type CapturedShot } from "../../../../shared/scanner/capture-bundle.ts";
import { repeatsOtherFace } from "../../../../shared/scanner/capture-session.ts";
import { likelySamePrint } from "../../../../shared/scanner/face-match.ts";
import type { ShotKind } from "../../../../shared/scanner/capture-plan.ts";
import { assessShot, issueText } from "../../../../shared/scanner/quality.ts";
import { GradeSetup } from "../scanner/GradeSetup";
import { GRADE_SLOTS } from "../scanner/grade-order";
import { GradePrice, type OpenGradePrice } from "./GradePrice";
import { GUIDE_STEPS } from "../scanner/PhotoGuide";
import { GuidedCapture } from "../scanner/GuidedCapture";
import { unchangedEvidence, type GradeReview } from "../scanner/ReviewScreen";
import { referenceFor, stillFromFile } from "../scanner/frames";
import { NotesAnswered, GradeResultActions } from "../scanner/NotesAnswered";
import { GradePhoto } from "../collection/GradePhoto";
import { GradeHistory } from "../collection/GradeHistory";
import { pickPhoto } from "../../pick-photo.ts";
import { cardLine, formatCgc, GradeDesk, WHY } from "./GradeDesk";
import { LookCamera } from "./mint/LookCamera";
import { MintCheck } from "./mint/MintCheck";
import { MintOffer } from "./mint/MintOffer";
import { useMintCheck } from "./mint/use-mint-check.ts";
import type { GradesPlace } from "../collection/MyGrades";
import guide from "../scanner/GradeGuide.module.css";
import { ScanValue } from "../value/ScanValue";
import { SavedPhotos } from "./SavedPhotos";
import styles from "./PhotoGrader.module.css";

const AREA_NAMES = { corners: "Corners", edges: "Edges", surface: "Surface", centering: "Centering" } as const;
const SEVERITY: Record<AreaSeverity, { label: string; tone: string }> = {
    "none-visible": { label: "Clean", tone: "clean" }, trace: { label: "Tiny flaw", tone: "clean" }, minor: { label: "Minor wear", tone: "worn" }, moderate: { label: "Moderate wear", tone: "worn" },
    major: { label: "Major", tone: "worn" }, unassessable: { label: "Limited view", tone: "unknown" },
};
const PROBLEM_TEXT: Record<PhotoProblem, string> = {
    blurry: "Blurry", glare: "Glare", "too-dark": "Too dark", "too-far": "Too far away", cropped: "Card cut off", angled: "Shot at an angle",
    "not-a-card": "No card found", "multiple-cards": "More than one card", "in-thick-holder": "Thick holder hides edges", "wrong-side": "Front and back swapped",
};

const HOLDER_ADVICE = "If a grading company sealed this card, leave it in its case and take the photo straight on, without glare. A card in a loose holder can come out for the photo.";
/** What to do about a photo. The AI writes it, but it can't be trusted to spare a graded card's case, so anything about a holder gets fixed words. */
const adviceFor = ({ advice, problems }: NonNullable<PhotoGradeResult["retake"]>) =>
    problems.includes("in-thick-holder") || /\b(?:holder|slab|encapsulat\w*)\b/i.test(advice) ? HOLDER_ADVICE : advice;

function allowanceText(allowance: PhotoGradeAllowance | null): string | null {
    if (!allowance) return "If you're out of photo grades, grading may use 1 search.";
    if (allowance.unlimited) return "Unlimited photo grades";
    if (allowance.gradesLeft > 0) return `${allowance.gradesLeft} photo grade${allowance.gradesLeft === 1 ? "" : "s"} left`;
    if (allowance.canOpenPack) return `Your next grade uses 1 search for ${allowance.gradesPerSearch} photo grades`;
    return "No photo grades left today. More at midnight Central.";
}

/** My grades opened afresh starts at its top, newest first. */
const NEW_PLACE = (): GradesPlace => ({ top: 0, query: "", sort: "newest" });

type Shots = Partial<Record<ShotKind, CapturedShot>>;
const orderedShots = (shots: Shots) => GRADE_SLOTS.flatMap(kind => shots[kind] ?? []);
const shotName = (shot: CapturedShot) => shot.unassigned ? "close-up " + (GRADE_SLOTS.indexOf(shot.kind) - 1) : shot.kind.replaceAll("-", " ");
/** Stays mounted while another page is open (`active` false), so photos taken for a grade and a grade in progress are kept. */
export function PhotoGrader({ active = true, onValue }: { active?: boolean; onValue?: OpenGradePrice }) {
    const [shots, setShots] = useState<Shots>({}), [removed, setRemoved] = useState<CapturedShot>();
    const [rejected, setRejected] = useState<CapturedShot>();
    const [unresolved, setUnresolved] = useState<GradeReview["unresolved"]>();
    const [notes, setNotes] = useState("");
    const [phase, setPhase] = useState<"setup" | "grading" | "history" | "result">("setup");
    const [result, setResult] = useState<PhotoGradeResult | null>(null);
    /** The result on screen was opened from My grades, so Back returns there. */
    const [saved, setSaved] = useState(false);
    const gradesPlace = useRef(NEW_PLACE());
    const phaseRef = useRef(phase), resultRef = useRef(result), savedRef = useRef(saved);
    const newest = useRef<PhotoGradeResult | null>(null);
    phaseRef.current = phase; resultRef.current = result; savedRef.current = saved;
    // My grades and a saved grade are browser history steps too, so Back works in browsers as well as Android.
    // Coming back to this page shows the step its entry names, so the screen and the way back always agree.
    useLayoutEffect(() => {
        if (!active) return;
        const back = () => {
            const state = entryState();
            if (state.view && state.view !== "grade") return;
            if (state.gradeView === "history") setPhase("history");
            // A refresh or a newer grade replaced the saved one, so its step has nothing to show: go on to the list.
            else if (state.gradeView === "saved") { if (savedRef.current && resultRef.current) setPhase("result"); else window.history.back(); }
            else if (phaseRef.current === "history" || phaseRef.current === "result" && savedRef.current) {
                if (newest.current) { setResult(newest.current); setSaved(false); }
                setPhase(newest.current || resultRef.current && !savedRef.current ? "result" : "setup");
            }
        };
        window.addEventListener("popstate", back);
        back();
        return () => window.removeEventListener("popstate", back);
    }, [active]);
    const [preview, setPreview] = useState<string | null>(null);
    const [camera, setCamera] = useState<ShotKind | null>(null);
    // A new object each time, so repeating the same message brings it back into view.
    const [error, showError] = useState<{ text: string } | null>(null);
    const setError = (text: string | null) => showError(text === null ? null : { text });
    const alert = useRef<HTMLParagraphElement>(null);
    const [allowance, setAllowance] = useState<PhotoGradeAllowance | null>(null);
    const [reading, setReading] = useState(false);
    const target = useRef<ShotKind | undefined>(undefined);
    const picker = useRef<HTMLInputElement>(null);
    const abort = useRef<AbortController | null>(null);
    /** The newest grade and the photos it came from: what a closer look needs. Kept while an older grade is open. */
    const [sent, setSent] = useState<GradePhotos | null>(null), [first, setFirst] = useState<PhotoGradeResult | null>(null);
    const mint = useMintCheck(first, sent, next => { if (!savedRef.current) setResult(next); }), deskHeading = useRef<HTMLHeadingElement>(null);
    newest.current = mint.result?.status === "graded" ? mint.result : null;
    const loading = useRef(false);
    const mobile = canScanCards();
    const ordered = orderedShots(shots);
    const pending = rejected && !shots[rejected.kind] ? rejected : undefined;
    const generic = new Set(ordered.filter(s => s.unassigned).map(s => s.kind));
    if (pending?.unassigned) generic.add(pending.kind);
    useHold("grade", phase !== "setup" || ordered.length > 0 || Boolean(removed || pending || notes.trim() || camera || reading || first));
    const photos = Object.fromEntries(ordered.map(shot => [shot.kind, shot.image.dataUrl]));
    useEffect(() => {
        const controller = new AbortController();
        fetchPhotoGradeAllowance(controller.signal).then(setAllowance, () => {});
        return () => { controller.abort(); abort.current?.abort(); };
    }, []);
    // The message sits by the Grade button, far below the top of the page on a phone. Take the person to it.
    useEffect(() => {
        if (!error || !active) return;
        alert.current?.focus({ preventScroll: true });
        alert.current?.scrollIntoView({ block: "center" });
    }, [error, active]);
    async function place(files: File[], kind?: ShotKind) {
        if (loading.current) return;
        const first = kind ?? pending?.kind;
        const empty = GRADE_SLOTS.filter(key => !shots[key] && key !== first);
        const slots = first ? [first, ...empty] : empty;
        if (!files.length || !slots.length) { setError(files.length ? "Choose a step to replace a photo." : "Choose a photo to upload."); return; }
        setError(null);
        loading.current = true;
        setReading(true);
        try {
            const next = { ...shots };
            for (const [i, file] of files.slice(0, slots.length).entries()) {
                const key = slots[i]!;
                const { image, luma } = await stillFromFile(file);
                if (!luma) throw new Error("That photo couldn't be read. Choose another.");
                if (rejected?.kind === key && image.dataUrl === rejected.image.dataUrl) {
                    setError("That's the same photo. Choose a different photo of the " + shotName(rejected) + ".");
                    setShots(next);
                    return;
                }
                const other = referenceFor((key === "front" ? next.back : key === "back" ? next.front : undefined)?.image);
                if (repeatsOtherFace(next, key, image.dataUrl) || other && likelySamePrint(other, luma)) {
                    setError(`That matches the other side. Choose a different photo of the ${key}.`);
                    setShots(next);
                    return;
                }
                const unassigned = key !== "front" && key !== "back" && (generic.has(key) || kind !== key);
                next[key] = { kind: key, unassigned, capturedAt: new Date().toISOString(), image, source: "file", retakes: shots[key] ? shots[key]!.retakes + 1 : 0,
                    quality: assessShot(luma, { kind: unassigned ? "front" : key, holder: "none", checkFraming: false }) };
            }
            setShots(next);
            if (files.length > slots.length) setError("The guide is full. Extra photos were left out.");
        } catch (e) { setError(e instanceof Error ? e.message : "Choose another photo."); }
        finally { loading.current = false; setReading(false); }
    }
    useEffect(() => {
        if (!active || phase !== "setup" || camera) return;
        const paste = (event: ClipboardEvent) => {
            if ((event.target as HTMLElement)?.closest("textarea,input,[contenteditable]")) return;
            const files = imageFiles(event.clipboardData?.items);
            if (files.length) { event.preventDefault(); void place(files); }
        };
        const drop = (event: DragEvent) => {
            if (event.defaultPrevented || !event.dataTransfer?.types.includes("Files")) return;
            event.preventDefault();
            if (event.type === "drop") void place(imageFiles(event.dataTransfer.files));
        };
        window.addEventListener("paste", paste);
        window.addEventListener("drop", drop);
        window.addEventListener("dragover", drop);
        return () => { window.removeEventListener("paste", paste); window.removeEventListener("drop", drop); window.removeEventListener("dragover", drop); };
    });
    function upload(kind?: ShotKind) {
        target.current = kind;
        picker.current?.click();
    }
    function step(kind: ShotKind) {
        if (reading) return;
        setPhase("setup");
        if (mobile) setCamera(kind);
        else upload(kind);
    }
    function reset() {
        abort.current?.abort();
        // Starting over leaves My grades and the saved grade behind, so Back doesn't walk through them again.
        const { gradeView, gradeArchive } = entryState();
        if (gradeView) window.history.go((gradeView === "saved" ? -2 : -1) - (gradeArchive ? 1 : 0));
        setShots({}); setRemoved(undefined); setRejected(undefined); setUnresolved(undefined); setNotes(""); setPreview(null); setCamera(null); setError(null); setResult(null); setFirst(null); setSent(null); setSaved(false); setPhase("setup");
    }
    async function grade(current: Shots) {
        const front = current.front?.image.dataUrl, back = current.back?.image.dataUrl;
        if (!front || !back || loading.current || phase !== "setup" || (abort.current && !abort.current.signal.aborted)) return;
        if (unchangedEvidence(current, unresolved)) return;
        if (rejected && (!current[rejected.kind] || current[rejected.kind]?.image.dataUrl === rejected.image.dataUrl)) {
            setError("Replace the " + shotName(rejected) + " before grading."); return;
        }
        if (repeatsOtherFace(current, "front", front)) { setError("The two photos match. Add a different photo of the back."); return; }
        const submitted = orderedShots(current);
        const controller = abort.current = new AbortController();
        setError(null); setPhase("grading");
        try {
            const photos: GradePhotos = { front, back, capture: submitted.map(captureHint), notes: notes.trim() || null, closeUps: submitted.slice(2).map(s => s.image.dataUrl) };
            const graded = await gradeCardPhotos(photos, controller.signal);
            if (controller.signal.aborted) return;
            setRejected(undefined);
            setUnresolved(graded.status !== "graded" && !graded.retake ? { shots: submitted, reason: graded.summary } : undefined);
            setSent(photos); setFirst(graded); setResult(graded); setSaved(false); setPreview(front); setPhase("result");
            if (graded.allowance) setAllowance(graded.allowance);
        } catch (e) {
            if (!controller.signal.aborted) { setError(e instanceof Error ? e.message : "Try grading again."); setPhase("setup"); }
        } finally { if (abort.current === controller) abort.current = null; }
    }
    const toResult = () => requestAnimationFrame(() => { window.scrollTo(0, 0); deskHeading.current?.focus({ preventScroll: true }); });
    const mine = () => {
        if (phase === "result" && saved && entryState().gradeView === "saved") { window.history.back(); return; }
        gradesPlace.current = NEW_PLACE();
        if (entryState().gradeView !== "history") pushEntry(window.location.href, { gradeView: "history" });
        setPhase("history");
    };
    if (phase === "history") return <GradeHistory place={gradesPlace} onNew={reset} onOpen={(opened, url) => {
        pushEntry(window.location.href, { gradeView: "saved" });
        setResult(opened); setSaved(true); setPreview(url); setPhase("result");
    }} />;
    if (phase === "grading") return <div className={styles.grader}><Grading photo={photos.front} count={ordered.length}
        onCancel={() => { abort.current?.abort(); setPhase("setup"); }} /></div>;
    // The camera never runs behind another page.
    if (camera && active) return <GuidedCapture startAt={camera} shots={ordered} holo
        grade={{ notes, onNotes: setNotes, allowance: allowanceText(allowance), replace: rejected, unresolved }}
        onCancel={draft => { setShots(draft); setCamera(null); }}
        onSend={bundle => {
            const next: Shots = Object.fromEntries(bundle.shots.map(s => [s.kind, s]));
            setShots(next); setCamera(null);
            void grade(next);
        }} />;
    const messages = <>
        {error && <p role="alert" tabIndex={-1} ref={alert}><strong className={styles.error}><span aria-hidden="true">✕</span> {error.text}</strong></p>}
        {ordered.filter(s => s.quality.issues.length)
            .map(s => <p key={s.kind}>{shotName(s)} · {issueText(s.unassigned ? "front" : s.kind, s.quality.issues[0]!)}</p>)}
    </>;
    return <>
        <input hidden type="file" accept="image/*" multiple ref={picker} onChange={e => {
            const files = Array.from(e.target.files ?? []);
            e.target.value = "";
            if (files.length) void place(files, target.current);
        }} />
        {phase === "result" && result?.status === "graded" && !saved && mint.cards && sent ? <>
            <GradeDesk result={result} cards={mint.cards} photos={mint.progress.photos} heading={deskHeading}
                offer={mint.offer && <MintOffer now={mint.offer} onStart={mint.start} />}
                note={mint.unchanged ? <p role="status">Nothing new was added, so {PHOTO_GRADES_SHOWN ? "your grade" : "its condition"} stays the same.</p>
                    : result.psa === 8 && (result.holder === "slab" || result.holder === "hard") ? <p>Through a case, {PHOTO_GRADES_SHOWN ? "an 8" : "near mint"} is the most these photos can show.</p> : null}
                price={onValue && <GradePrice key={result.id} result={result} active={active && !mint.open} onValue={onValue} />}
                more={<ResultDetails result={result} separatePrice={!!onValue} />}
                actions={<GradeResultActions main={!mint.offer} onAgain={reset} onMyGrades={mine} saved={result.savedToGrades === true} />} />
            {mint.open && active && <MintCheck looks={mint.looks} failed={mint.failed} onRetry={() => void mint.load()} photos={{ front: sent.front, back: sent.back }} cards={mint.cards}
                grade={PHOTO_GRADES_SHOWN ? `PSA ${result.psa}` : conditionName(result)?.toLowerCase() || "this result"} progress={mint.progress} onProgress={mint.setProgress} camera={mobile ? add => <LookCamera key={add.look.id} {...add} /> : undefined}
                choose={async (_look, dropped) => { const file = dropped ?? await pickPhoto(); return file && (await stillFromFile(file)).image.dataUrl; }}
                check={mint.check} readNote={mint.readNote} finish={async done => { await mint.finish(done); toResult(); }}
                onStop={() => { mint.stop(); toResult(); }} onDone={() => { mint.done(); toResult(); }} />}
        </> : phase === "result" && result ? <div className={`${styles.grader} ${styles.wide}`}><Result result={result} front={preview} opened={saved}
            retakeName={i => ordered[i - 1] && shotName(ordered[i - 1]!)} onRetake={i => {
                const shot = i && ordered[i - 1];
                if (!shot) { setPhase("setup"); return; }
                setRejected(shot);
                setShots(previous => ({ ...previous, [shot.kind]: undefined }));
                step(shot.kind);
            }}
            onAgain={reset} onMyGrades={mine} /></div> :
        <GradeSetup photos={photos} camera={mobile} notes={notes} onNotes={setNotes} onStep={step} generic={generic}
            replacement={pending && shotName(pending)}
            unresolved={unchangedEvidence(shots, unresolved) ? unresolved?.reason : undefined}
            onStart={() => mobile ? step(pending?.kind ?? GUIDE_STEPS.find(k => !shots[k]) ?? "front") : upload()}
            onUpload={() => upload()} onFiles={files => void place(files)} onGrade={() => void grade(shots)} busy={reading}
            onRemove={kind => { setRemoved(shots[kind]); setShots(current => ({ ...current, [kind]: undefined })); setError(null); }}
            removed={removed?.kind} onRestore={() => { setShots(current => ({ ...current, [removed!.kind]: current[removed!.kind] ?? removed })); setRemoved(undefined); }}
            allowance={allowanceText(allowance)} message={messages} myGrades={<button type="button" disabled={reading} className={guide.secondary} onClick={mine}>My grades</button>} />}
    </>;
}

function Grading({ photo, count, onCancel }: { photo?: string; count: number; onCancel: () => void }) {
    return <div className={styles.grading}>
        <div className={styles.scan}>{photo && <img src={photo} alt="" />}<span className={styles.beam} aria-hidden="true" /></div>
        <p className={styles.step} role="status">Grading your card from {count} photos…</p>
        <button type="button" className={styles.quiet} onClick={onCancel}>Cancel</button>
    </div>;
}

function Result({ result, front, opened, retakeName, onRetake, onAgain, onMyGrades }: {
    result: PhotoGradeResult; front: string | null; /** From My grades, not just graded. */ opened: boolean; onMyGrades: () => void; retakeName: (photo: number) => string | undefined; onRetake: (photo?: number) => void; onAgain: () => void;
}) {
    const mint = result.mint && mintWords(result.mint), retakePhoto = result.retake?.photo, retakeLabel = retakePhoto && retakeName(retakePhoto);
    const heading = useRef<HTMLHeadingElement>(null);
    useEffect(() => { heading.current?.focus(); }, [result.id]);
    if (result.status !== "graded") return <div className={styles.retakeView}>
        <span className={styles.retakeMark} aria-hidden="true">▲</span>
        <h2 className={styles.title} tabIndex={-1} ref={heading}>{result.status === "retake" && retakeLabel ? `Let's retake the ${retakeLabel}` : "We couldn't grade this one"}</h2>
        <p className={styles.lede}>{result.status === "retake" ? result.retake ? adviceFor(result.retake) : result.summary : result.summary}</p>
        {result.status === "ungradable" && result.retake && <p className={styles.issue}><span className={styles.issueMark} aria-hidden="true">▲</span><span>{adviceFor(result.retake)}</span></p>}
        {result.retake && result.retake.problems.length > 0 && <ul className={styles.chips}>{result.retake.problems.map(problem => <li key={problem}>{PROBLEM_TEXT[problem]}</li>)}</ul>}
        <p className={styles.fine}>You weren't charged for this.</p>
        <div className={styles.actions}>
            <button type="button" className={styles.primary} onClick={() => onRetake(retakePhoto)}>{retakeLabel ? "Retake " + retakeLabel : "Review photos"}</button>
            <button type="button" className={styles.quiet} onClick={onAgain}>Start over</button>
        </div>
    </div>;
    return <div className={styles.result}>
        <div className={styles.hero}>
            {opened && result.photos?.length ? <SavedPhotos id={result.id} photos={result.photos} thumbnail={front} title={cardLine(result)} />
                : front && <GradePhoto className={styles.heroPhoto} src={front} alt="Your card" />}
            <div className={styles.heroText}>
                <p className={styles.eyebrow}>{PHOTO_GRADES_SHOWN ? "Grade" : "Condition"}</p>
                <h2 className={styles.cardName} tabIndex={-1} ref={heading}>{cardLine(result)}</h2>
                {!PHOTO_GRADES_SHOWN ? <p className={styles.verdict}><strong>{conditionName(result)}</strong></p> : <><div className={styles.grades}>
                    <Grade main company="PSA" value={result.psa === null ? "–" : String(result.psa)} />
                    <Grade company="CGC" value={result.cgc === null ? "–" : formatCgc(result.cgc)} />
                </div>
                {result.condition && <p className={styles.condition}><strong>{result.condition}</strong> {conditionName(result)}</p>}</>}
            </div>
        </div>
        {mint && <section className={styles.why}><h3 className={styles.whyTitle}>{mint.title}</h3><p className={styles.summary}>{mint.summary}</p></section>}
        <GradeReasons result={result} />
        <ResultDetails result={result} />
        {PHOTO_GRADES_SHOWN && <p className={styles.fine}>Not an official PSA or CGC grade.</p>}
        <GradeResultActions onAgain={onAgain} onMyGrades={onMyGrades} saved={result.savedToGrades === true} />
    </div>;
}

/** What follows from a grade, on a new one and on one opened from My grades. */
function ResultDetails({ result, separatePrice = false }: { result: PhotoGradeResult; separatePrice?: boolean }) {
    // Also wait during the brief fallback while the full Grade desk prepares its photos.
    const [priced, setPriced] = useState(false);
    return <>
        <NotesAnswered answers={result.noteAnswers ?? []} condition={conditionName(result)} />
        {!separatePrice && result.card?.name && !priced && <button type="button" className={styles.secondary} onClick={() => setPriced(true)}>Check today’s value</button>}
        {!separatePrice && result.card?.name && priced && <ScanValue key={`${result.psa} ${result.cgc} ${result.condition}`} result={result} />}
        {(result.reused || result.costUsd !== null) && <p className={styles.fine}>{result.reused ? "These photos were graded before, so this one was free." : ""}
            {result.costUsd !== null && ` AI cost ${result.costUsd < 0.01 ? `${(result.costUsd * 100).toFixed(2)}¢` : `$${result.costUsd.toFixed(3)}`}.`}</p>}
        {result.savedForTraining && <RealGrade id={result.id} />}
        {result.savedToGrades === false && <p role="alert">Your grade is ready, but it couldn't be saved to My grades.</p>}
    </>;
}

/** Why it got this grade: the grader's summary, then each area of the card. */
export function GradeReasons({ result }: { result: Pick<PhotoGradeResult, "summary" | "areas" | "condition" | "psa" | "mint"> }) {
    const limiting = limitingArea(result.areas), told = (text: string) => conditionNote(text, conditionName(result));
    return <section className={styles.why} aria-labelledby="why-this-grade">
        <h3 className={styles.whyTitle} id="why-this-grade">{WHY}</h3>
        <p className={styles.summary}>{told(result.summary)}</p>
        <ul className={styles.areas}>
            {result.areas.map(area => {
                const severity = area.severity ? SEVERITY[area.severity] : null;
                return <li key={area.area} className={styles.area} data-limiting={area.area === limiting || undefined}>
                    <div className={styles.areaHead}><h4>{AREA_NAMES[area.area]}</h4>
                        <span className={styles.severity} data-tone={severity?.tone ?? "unknown"}>{severity?.label ?? "No notes"}</span></div>
                    {area.area === limiting && <p className={styles.limiting}>Holding it back</p>}
                    {area.notes.length > 0 && <ul className={styles.notes}>{area.notes.map(note => <li key={note}>{told(note)}</li>)}</ul>}
                </li>;
            })}
        </ul>
    </section>;
}

function Grade({ company, value, main }: { company: string; value: string; main?: boolean }) {
    return <div className={styles.grade} data-main={main}><span className={styles.company}>{company}</span><span className={styles.gradeValue}>{value}</span></div>;
}

/** A saved grade: whoever knows what the card really graded can add it. */
function RealGrade({ id }: { id: string }) {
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
    return <details className={styles.realGrade}>
        <summary><span><strong>{PHOTO_GRADES_SHOWN ? "Know the real grade?" : "Know its real condition?"}</strong> Add it here.</span></summary>
        {state === "saved" ? <p className={styles.fine} role="status">Thanks. Your correction was saved.</p> : <div className={styles.correction}>
            {PHOTO_GRADES_SHOWN && <><label>PSA<select value={psa} onChange={event => setPsa(event.target.value)}><option value="">–</option>
                {Array.from({ length: 10 }, (_, index) => 10 - index).map(value => <option key={value} value={value}>{value}</option>)}</select></label>
            <label>CGC<select value={cgc} onChange={event => setCgc(event.target.value)}><option value="">–</option>
                {Array.from({ length: 19 }, (_, index) => 10 - index / 2).map(value => <option key={value} value={value}>{formatCgc(value)}</option>)}</select></label></>}
            <label>Condition<select value={condition} onChange={event => setCondition(event.target.value)}><option value="">–</option>
                {CONDITION_CODES.map(code => <option key={code} value={code}>{CONDITION_NAMES[code]}</option>)}</select></label>
            <label className={styles.noteField}>Note<input value={note} maxLength={500} placeholder={PHOTO_GRADES_SHOWN ? "Graded PSA 8 in 2025, small edge nick…" : "Small edge nick on the back…"} onChange={event => setNote(event.target.value)} /></label>
            <div className={styles.realGradeActions}>
                <button type="button" className={styles.secondary} disabled={state === "saving" || !psa && !cgc && !condition && !note.trim()} onClick={() => void save()}>Save correction</button>
            </div>
        </div>}
        {error && <p className={styles.error} role="alert"><span aria-hidden="true">✕</span> {error}</p>}
    </details>;
}
