import { useEffect, useRef, useState, type ReactNode } from "react";
import { addLookPhoto, answerLook, ANYTHING_ELSE, backCorners, closeOpenQuestion, hasNewPhotos, mintSteps, needsPhoto, nextSkipped, noteRead, skipLook, writeNote, type LookAnswer, type MintLook, type MintProgress } from "../../../../../shared/mint-check.ts";
import { MAX_NOTES_LENGTH } from "../../../../../shared/scanner/capture-bundle.ts";
import { useBack } from "../../../back.ts";
import { BackIcon } from "../../scanner/icons.tsx";
import { CardFace, type CardMark, type CardSide } from "./CardFace.tsx";
import { SpotPhoto } from "./SpotPhoto.tsx";
import styles from "./MintCheck.module.css";

export interface AddPhoto { look: MintLook; onPhoto: (photo: string) => void; onSkip: () => void; onBack: () => void }
const WIDE = "(min-width: 1100px) and (min-aspect-ratio: 1 / 1)";
function useWide() {
    const [wide, setWide] = useState(() => matchMedia(WIDE).matches);
    useEffect(() => { const query = matchMedia(WIDE), change = () => setWide(query.matches); query.addEventListener("change", change); return () => query.removeEventListener("change", change); }, []);
    return wide;
}
const samePlace = (a: MintLook, b: MintLook) => a.side === b.side && a.at.x === b.at.x && a.at.y === b.at.y;
const reason = (error: unknown) => error instanceof Error ? error.message : "Check your connection.";
const CORNERS = 4;
const ANSWERS: [LookAnswer, string][] = [["yes", "Yes"], ["no", "No"], ["not-sure", "Not sure"]];

/**
 * One thing at a time, full screen: the four back corners, then a question about one spot on this card, a close-up only where the answer
 * calls for one, room to say anything else in their own words, then a final look at everything. Stopping is always one tap and always keeps the grade.
 */
export function MintCheck({ looks, failed, onRetry, photos, cards, grade, progress, onProgress, camera, choose, check, readNote, finish, onStop, onDone }: {
    /** What the AI wants to know about this card after the back corners, in order. Null while it is still being written: the corners never wait for it. */
    looks: readonly MintLook[] | null;
    failed?: string | null; onRetry: () => void;
    photos: Record<"front" | "back", string>;
    /** Both sides cut out, for a large screen's view of the whole card. */
    cards: Record<"front" | "back", CardSide>;
    /** The grade that stays if the person stops, e.g. "PSA 8". */
    grade: string;
    progress: MintProgress; onProgress: (progress: MintProgress) => void;
    /** The full-screen camera on a phone. Left out on a computer, which chooses files instead. */
    camera?: (add: AddPhoto) => ReactNode;
    choose: (look: MintLook, dropped?: File) => Promise<string | null>;
    /** Looks at a new photo on the device, free: what is wrong with it, or null. */
    check: (look: MintLook, photo: string) => Promise<{ title: string; fix: string } | null>;
    /** Reads what the person wrote, about one look or the whole card, and answers with the photos that would show it. */
    readNote: (text: string, about: MintLook | null) => Promise<MintLook[]>;
    finish: (progress: MintProgress) => Promise<void>;
    onStop: () => void;
    /** Everything was answered and no new photo was added, so there is nothing more to look at. */
    onDone: () => void;
}) {
    const all = [...backCorners(cards.back.box), ...looks ?? []], plan = mintSteps(all, progress), look: MintLook | undefined = plan.steps[progress.at];
    const open = !!looks && !look && !progress.closed;
    const [shooting, setShooting] = useState(false);
    const [poor, setPoor] = useState<{ photo: string; title: string; fix: string } | null>(null);
    const [reading, setReading] = useState(false), [ending, setEnding] = useState<"working" | "failed" | null>(null), [why, setWhy] = useState("");
    const [picked, setPicked] = useState<LookAnswer | null>(null), [over, setOver] = useState(false);
    const [typing, setTyping] = useState(false), [note, setNote] = useState<"reading" | "failed" | null>(null);
    const wide = useWide(), field = useRef<HTMLTextAreaElement>(null);
    const alive = useRef(true), dialog = useRef<HTMLDivElement>(null), heading = useRef<HTMLHeadingElement>(null);
    useEffect(() => { alive.current = true; return () => { alive.current = false; }; }, []);
    const answer = look && progress.answers[look.id];
    const asking = !!look?.question && !shooting && !poor && !reading;
    const step = note ?? (open ? "open" : !look ? ending ?? (failed ? "failed-looks" : "writing") : `${look.id}-${poor ? "poor" : reading ? "reading" : typing ? "type" : asking ? "ask" : "photo"}`);
    // Tapping "Type what you see" opens the keyboard. The open question doesn't: most people have nothing to add.
    useEffect(() => { (typing && !note ? field.current : heading.current)?.focus({ preventScroll: true }); }, [step]);
    useEffect(() => { const before = document.body.style.overflow; document.body.style.overflow = "hidden"; return () => { document.body.style.overflow = before; }; }, []);

    // The phone's keyboard covers the page: keep the whole step in the part still showing.
    useEffect(() => {
        const view = window.visualViewport;
        if (!view) return;
        const fit = () => { if (dialog.current) { dialog.current.style.height = `${view.height}px`; dialog.current.style.top = `${view.offsetTop}px`; } };
        fit(); view.addEventListener("resize", fit); view.addEventListener("scroll", fit);
        return () => { view.removeEventListener("resize", fit); view.removeEventListener("scroll", fit); };
    }, []);

    async function end(next: MintProgress) {
        if (!hasNewPhotos(next)) { onDone(); return; }
        setEnding("working");
        try { await finish(next); } catch (error) { if (alive.current) { setWhy(reason(error)); setEnding("failed"); } }
    }
    function move(to: MintProgress) {
        const next = to.seen !== undefined ? nextSkipped(all, to) : to;
        setPoor(null); setPicked(null); setTyping(false);
        const following = mintSteps(all, next).steps[next.at];
        setShooting(!!following && !following.question);
        onProgress(next);
        if (looks && !following && next.closed) void end(next);
    }
    // Opened again after the final look didn't finish: everything is answered, so it takes that look now.
    useEffect(() => { if (looks && !look && progress.closed && !ending) void end(progress); }, [!!looks]);
    const about = look ?? null, noteKey = look?.id ?? ANYTHING_ELSE, written = progress.notes[noteKey] ?? "";
    async function send() {
        if (!written.trim()) return;
        setNote("reading");
        try {
            const followUps = await readNote(written.trim(), about);
            if (!alive.current) return;
            setNote(null); move(noteRead(progress, about, followUps));
        } catch (error) { if (alive.current) { setWhy(reason(error)); setNote("failed"); } }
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
        if (note === "reading") return;
        if (note) { setNote(null); return; }
        if (poor) { setPoor(null); return; }
        if (typing) { setTyping(false); return; }
        if (shooting && look?.question) { setShooting(false); return; }
        // Back over the open question, which sits between the last look and its own follow-ups.
        if (look && progress.closed && progress.at === plan.openAt) { setShooting(false); onProgress({ ...progress, closed: false, followUps: { ...progress.followUps, [ANYTHING_ELSE]: [] } }); return; }
        if ((look || open) && progress.at > 0) { setShooting(false); onProgress({ ...progress, at: progress.at - 1 }); return; }
        onStop();
    }
    const goBack = useRef(back); goBack.current = back;
    useBack(true, back);
    useEffect(() => {
        const key = (event: KeyboardEvent) => {
            if (event.key === "Escape") { event.preventDefault(); goBack.current(); }
            if (event.key !== "Tab" || !dialog.current) return;
            const controls = [...dialog.current.querySelectorAll<HTMLElement>("button:enabled, textarea:enabled")].filter(control => control.getClientRects().length);
            const first = controls[0], last = controls.at(-1), edge = event.shiftKey ? first : last;
            if (document.activeElement === edge) { event.preventDefault(); (event.shiftKey ? last : first)?.focus(); }
        };
        window.addEventListener("keydown", key);
        return () => window.removeEventListener("keydown", key);
    }, []);

    const skip = () => look && move(skipLook(progress, look));
    if (look && camera && shooting && !poor && !reading) return <>{camera({ look, onPhoto: photo => void added(photo), onSkip: skip, onBack: back })}</>;
    // The rail counts the open question as a step of its own. The corners keep their place: questions that arrive later only divide what comes after them.
    const total = plan.steps.length + 1, now = open ? plan.openAt : progress.at + (progress.at >= plan.openAt && progress.closed ? 1 : 0);
    const box = (label: string, placeholder: string) => <textarea ref={field} className={styles.note} aria-label={label} placeholder={placeholder} rows={3} maxLength={MAX_NOTES_LENGTH} value={written}
        onChange={event => onProgress(writeNote(progress, noteKey, event.target.value))}
        onKeyDown={event => { if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) { event.preventDefault(); void send(); } }} />;
    const faces = (marked: boolean) => (["front", "back"] as const).map(side => <CardFace key={side} side={cards[side]} name={side === "front" ? "Front of your card" : "Back of your card"} quiet={marked && !!look && look.side !== side}
        marks={plan.steps.flatMap((item, index): CardMark[] => item.side !== side || item.frame === "card" || item.id !== look?.id && (look && samePlace(item, look) || plan.steps.findIndex(other => samePlace(other, item)) !== index) ? []
            : [{ id: item.id, at: item.at, state: item.id === look?.id ? "now" : index < progress.at || open ? "done" : "next" }])} />);
    const gathered = plan.steps.filter(item => progress.photos[item.id]);
    const gatheredRow = wide && gathered.length > 0 && <div className={styles.gathered}><h3>Added so far</h3><ul>{gathered.map(item => <li key={item.id}><img src={progress.photos[item.id]} alt={item.ask ?? item.place} /></li>)}</ul></div>;
    const stop = <button type="button" className={styles.stop} onClick={onStop}>Stop, keep {grade}</button>;
    return <div className={styles.overlay} role="dialog" aria-modal="true" aria-label="Check if it's mint" ref={dialog}>
        <header className={styles.top}>
            {(look || open) && note !== "reading" ? <button type="button" className={styles.back} onClick={back} aria-label="Back"><BackIcon /></button> : <span className={styles.back} />}
            <div className={styles.rail} role="img" aria-label={look || open ? looks ? `${now + 1} of ${total}` : `Back corner ${now + 1} of ${CORNERS}` : looks ? "All answered" : "Back corners done"}>
                {Array.from({ length: total }, (_, index) => <i key={index} style={{ flexGrow: index < CORNERS ? 1 : 3 / (total - CORNERS) }} data-state={index < now ? "done" : index === now ? "now" : undefined} />)}</div>
            {ending === "working" ? null : stop}
        </header>
        {note ? <div className={styles.wait} key={step}>
            {note === "reading" && <div className={styles.scan}><img src={photos[look?.side ?? "front"]} alt="" /><span aria-hidden="true" /></div>}
            <h2 tabIndex={-1} ref={heading}>{note === "reading" ? "Reading your note…" : "Your note didn't send"}</h2>
            <p>{note === "reading" ? "Working out which photo would show it." : `It's saved here. ${why}`}</p>
            {note === "failed" && <div className={styles.actions}><button type="button" className={styles.primary} onClick={() => void send()}>Try again</button></div>}
        </div> : open ? <div className={styles.stage} data-typing>
            {wide ? <div className={styles.pair}>{faces(true)}</div> : <div className={styles.photo} data-still><img className={styles.still} src={photos.front} alt="Your card" /></div>}
            <div className={styles.words} key={step}>
                <h2 tabIndex={-1} ref={heading}>Anything else you've noticed?</h2>
                <p>Say it in your own words. If a photo would show it better, we'll ask for one.</p>
                {box("Anything else you've noticed", "Anything the photos might miss")}
                <div className={styles.actions}>{written.trim() ? <button type="button" className={styles.primary} onClick={() => void send()}>Add this</button>
                    : <button type="button" className={styles.secondary} onClick={() => move(closeOpenQuestion(progress))}>Nothing to add</button>}</div>
                {gatheredRow}
            </div>
        </div> : look ? <div className={styles.stage} data-typing={typing || undefined}>
            {wide && <div className={styles.map}>{faces(true)}</div>}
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
                        <button type="button" className={styles.secondary} onClick={skip}>{look.question ? "Skip this spot" : "Skip this photo"}</button>
                    </div>
                </> : typing ? <>
                    <h2 tabIndex={-1} ref={heading}>What do you see here?</h2>
                    {box("What you see here", look.example ?? "Anything that looks off here")}
                    <div className={styles.actions}><button type="button" className={styles.primary} disabled={!written.trim()} onClick={() => void send()}>Add this</button></div>
                </> : asking ? <>
                    <h2 tabIndex={-1} ref={heading}>{look.question}</h2>
                    <p>{look.how}</p>
                    <div className={styles.answers}>{ANSWERS.map(([value, label]) => <button key={value} type="button" className={styles.secondary}
                        aria-pressed={(picked ?? answer) === value} onClick={() => reply(value)}>{label}</button>)}</div>
                    {wide ? <div className={styles.own}><p>Or say it in your own words</p>{box("Say it in your own words", look.example ?? "Anything that looks off here")}
                        {written.trim() && <button type="button" className={styles.primary} onClick={() => void send()}>Add this</button>}</div>
                        : <button type="button" className={styles.type} onClick={() => setTyping(true)}>{written ? "Change what you typed" : "Type what you see"}</button>}
                </> : <>
                    <h2 tabIndex={-1} ref={heading}>{look.ask ?? (look.question ? "Add a close‑up of this spot" : `Add one photo: ${look.place.toLowerCase()}`)}</h2>
                    <p>{look.question ? look.take : `${look.how} ${look.take}`}</p>
                    <div className={styles.actions}>
                        <button type="button" className={styles.primary} onClick={() => void choose(look).then(added)}>Choose a photo</button>
                        <button type="button" className={styles.secondary} onClick={skip}>{look.question ? "Skip this spot" : "Skip this photo"}</button>
                    </div>
                    <p className={styles.drop}>Or drop your photo here</p>
                </>}
                {gatheredRow}
            </div>
        </div> : <div className={styles.wait} key={step}>
            {ending !== "failed" && !failed && <div className={styles.scan}><img src={photos.front} alt="" /><span aria-hidden="true" /></div>}
            <h2 tabIndex={-1} ref={heading}>{ending === "failed" ? "The final look didn't finish" : failed ? "The questions didn't load" : ending ? "Taking the final look…" : "Looking over your card…"}</h2>
            <p>{ending === "failed" ? `Your photos and answers are saved. ${why}` : failed ? `Your photos are saved. ${failed}` :
                ending ? "Your new photos and answers, together with the first ones." : "Choosing what else to ask about this one."}</p>
            {(ending === "failed" || failed) && <div className={styles.actions}><button type="button" className={styles.primary} onClick={() => ending ? void end(progress) : onRetry()}>Try again</button></div>}
        </div>}
    </div>;
}
