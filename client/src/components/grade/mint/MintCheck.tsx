import { useEffect, useRef, useState, type ReactNode } from "react";
import { addLookPhoto, answerLook, hasNewPhotos, needsPhoto, skipLook, type LookAnswer, type MintLook, type MintProgress } from "../../../../../shared/mint-check.ts";
import { BackIcon } from "../../scanner/icons.tsx";
import { SpotPhoto } from "./SpotPhoto.tsx";
import styles from "./MintCheck.module.css";

export interface AddPhoto { look: MintLook; onPhoto: (photo: string) => void; onSkip: () => void; onBack: () => void }
const ANSWERS: [LookAnswer, string][] = [["yes", "Yes"], ["no", "No"], ["not-sure", "Not sure"]];

/**
 * One thing at a time, full screen: a question about one spot on this card, a close-up only where the answer
 * calls for one, then a final look at everything. Stopping is always one tap and always keeps the grade.
 */
export function MintCheck({ looks, failed, onRetry, photos, grade, progress, onProgress, camera, choose, check, finish, onStop, onDone }: {
    /** What the AI wants to know about this card, in order. Null while it is still being written. */
    looks: readonly MintLook[] | null;
    failed?: boolean; onRetry: () => void;
    photos: Record<"front" | "back", string>;
    /** The grade that stays if the person stops, e.g. "PSA 8". */
    grade: string;
    progress: MintProgress; onProgress: (progress: MintProgress) => void;
    /** The full-screen camera on a phone. Left out on a computer, which chooses files instead. */
    camera?: (add: AddPhoto) => ReactNode;
    choose: (look: MintLook, dropped?: File) => Promise<string | null>;
    /** Looks at a new photo on the device, free: what is wrong with it, or null. */
    check: (look: MintLook, photo: string) => Promise<{ title: string; fix: string } | null>;
    finish: (progress: MintProgress) => Promise<void>;
    onStop: () => void;
    /** Everything was answered and no new photo was added, so there is nothing more to look at. */
    onDone: () => void;
}) {
    const look = looks?.[progress.at];
    const [shooting, setShooting] = useState(false);
    const [poor, setPoor] = useState<{ photo: string; title: string; fix: string } | null>(null);
    const [reading, setReading] = useState(false), [ending, setEnding] = useState<"working" | "failed" | null>(null);
    const [picked, setPicked] = useState<LookAnswer | null>(null), [over, setOver] = useState(false);
    const alive = useRef(true), dialog = useRef<HTMLDivElement>(null), heading = useRef<HTMLHeadingElement>(null);
    useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
    const answer = look && progress.answers[look.id];
    const asking = !!look?.question && !shooting && !poor && !reading;
    const step = !look ? ending ?? (failed ? "failed-looks" : "writing") : `${look.id}-${poor ? "poor" : reading ? "reading" : asking ? "ask" : "photo"}`;
    useEffect(() => { heading.current?.focus({ preventScroll: true }); }, [step]);
    useEffect(() => { const before = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = before; }; }, []);

    async function end(next: MintProgress) {
        if (!hasNewPhotos(next)) { onDone(); return; }
        setEnding("working");
        try { await finish(next); } catch { if (alive.current) setEnding("failed"); }
    }
    function move(next: MintProgress) {
        setPoor(null); setPicked(null);
        const following = looks?.[next.at];
        setShooting(!!following && !following.question);
        onProgress(next);
        if (looks && next.at >= looks.length) void end(next);
    }
    // A look without a question goes straight to its photo, also when the check is opened again at one.
    useEffect(() => { if (look && !look.question) setShooting(true); }, [look?.id]);
    function reply(value: LookAnswer) {
        if (!look || picked) return;
        setPicked(value);
        // Long enough to see the choice land.
        window.setTimeout(() => {
            if (!alive.current) return;
            const next = answerLook(progress, look, value);
            if (needsPhoto(look, value)) { setPicked(null); onProgress(next); setShooting(true); } else move(next);
        }, 180);
    }
    async function added(photo: string | null) {
        if (!look || !photo) return;
        setPoor(null); setReading(true);
        const problem = await check(look, photo);
        if (!alive.current) return;
        setReading(false);
        if (problem) setPoor({ photo, ...problem }); else move(addLookPhoto(progress, look, photo));
    }
    function back() {
        if (poor) { setPoor(null); return; }
        if (shooting && look?.question) { setShooting(false); return; }
        if (look && progress.at > 0) { setShooting(false); onProgress({ ...progress, at: progress.at - 1 }); return; }
        onStop();
    }
    const goBack = useRef(back); goBack.current = back;
    useEffect(() => {
        const key = (event: KeyboardEvent) => {
            if (event.key === "Escape") { event.preventDefault(); goBack.current(); }
            if (event.key !== "Tab" || !dialog.current) return;
            const controls = [...dialog.current.querySelectorAll<HTMLElement>("button:enabled")].filter(control => control.getClientRects().length);
            const first = controls[0], last = controls.at(-1), edge = event.shiftKey ? first : last;
            if (document.activeElement === edge) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
        };
        window.addEventListener("keydown", key);
        return () => window.removeEventListener("keydown", key);
    }, []);

    const skip = () => look && move(skipLook(progress, look));
    if (look && camera && shooting && !poor && !reading) return <>{camera({ look, onPhoto: photo => void added(photo), onSkip: skip, onBack: back })}</>;
    const total = looks?.length ?? 0, stop = <button type="button" className={styles.stop} onClick={onStop}>Stop, keep {grade}</button>;
    return <div className={styles.overlay} role="dialog" aria-modal="true" aria-label="Check if it's mint" ref={dialog}>
        <header className={styles.top}>
            {look ? <button type="button" className={styles.back} onClick={back} aria-label="Back"><BackIcon /></button> : <span className={styles.back} />}
            {total > 0 && <div className={styles.rail} role="img" aria-label={look ? `${progress.at + 1} of ${total}` : "All answered"}>
                {looks!.map((item, index) => <i key={item.id} data-state={index < progress.at ? "done" : index === progress.at ? "now" : undefined} />)}</div>}
            {ending === "working" ? null : stop}
        </header>
        {look ? <div className={styles.stage}>
            {poor || reading && camera ? <div className={styles.photo} data-still><img className={styles.still} src={poor?.photo ?? photos[look.side]} alt="Your photo" /></div> : <SpotPhoto src={photos[look.side]} look={look} />}
            <div className={styles.words} key={step} data-over={over || undefined}
                onDragOver={event => { if (!asking) { event.preventDefault(); setOver(true); } }} onDragLeave={() => setOver(false)}
                onDrop={event => { event.preventDefault(); setOver(false); const file = event.dataTransfer.files[0]; if (!asking && file) void choose(look, file).then(added); }}>
                <p className={styles.place}>{look.place}</p>
                {reading ? <h2 tabIndex={-1} ref={heading}>Checking your photo…</h2> : poor ? <>
                    <h2 tabIndex={-1} ref={heading}>{poor.title}</h2>
                    <p>{poor.fix}</p>
                    <div className={styles.actions}>
                        <button type="button" className={styles.primary} onClick={() => { setPoor(null); if (!camera) void choose(look).then(added); }}>{camera ? "Take it again" : "Choose another photo"}</button>
                        <button type="button" className={styles.secondary} onClick={skip}>Skip this spot</button>
                    </div>
                </> : asking ? <>
                    <h2 tabIndex={-1} ref={heading}>{look.question}</h2>
                    <p>{look.how}</p>
                    <div className={styles.answers}>{ANSWERS.map(([value, label]) => <button key={value} type="button" className={styles.secondary}
                        aria-pressed={(picked ?? answer) === value} onClick={() => reply(value)}>{label}</button>)}</div>
                </> : <>
                    <h2 tabIndex={-1} ref={heading}>{look.question ? "Add a close-up of this spot" : `Add one photo: ${look.place.toLowerCase()}`}</h2>
                    <p>{look.question ? look.take : `${look.how} ${look.take}`}</p>
                    <div className={styles.actions}>
                        <button type="button" className={styles.primary} onClick={() => void choose(look).then(added)}>Choose a photo</button>
                        <button type="button" className={styles.secondary} onClick={skip}>Skip this spot</button>
                    </div>
                    <p className={styles.drop}>Or drop it here.</p>
                </>}
            </div>
        </div> : <div className={styles.wait} key={step}>
            {ending !== "failed" && !failed && <div className={styles.scan}><img src={photos.front} alt="" /><span aria-hidden="true" /></div>}
            <h2 tabIndex={-1} ref={heading}>{ending === "failed" ? "The final look didn't finish" : failed ? "The questions didn't load" : ending ? "Taking the final look…" : "Looking over your card…"}</h2>
            <p>{ending === "failed" ? `Your photos and answers are saved. ${grade} stays until it works.` : failed ? `Check your connection. ${grade} stays either way.` :
                ending ? "Your new photos and answers, together with the first ones." : "Picking the spots worth a closer look."}</p>
            {(ending === "failed" || failed) && <div className={styles.actions}><button type="button" className={styles.primary} onClick={() => ending ? void end(progress) : onRetry()}>Try again</button></div>}
        </div>}
    </div>;
}
