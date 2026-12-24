import type { ReactNode } from "react";
import { LAMP_PLAN, type ShotKind } from "../../../../shared/scanner/capture-plan.ts";
import { CheckIcon } from "./icons.tsx";
import guide from "./GradeGuide.module.css";
import styles from "./LampStep.module.css";

const HOW = ["Lay the card flat with one lamp low on the left. Hold the phone straight above.", "Keep the card where it is and move the lamp to the right."];

/**
 * Asked for only when a card could be a 10: the front twice more, with one lamp low on each side. The page
 * owns the photos and the call to the grader; finishing without them is always possible, for a 9 at most.
 */
export function LampStep({ photos, camera, busy, onTake, onFinish, onSkip, message }: {
    photos: Partial<Record<ShotKind, string>>;
    /** True on a phone or tablet with a camera; a computer chooses files instead. */
    camera: boolean;
    busy: boolean;
    /** Take or choose photos: one step's when named, otherwise whichever are missing. */
    onTake: (kind?: ShotKind) => void;
    onFinish: () => void;
    onSkip: () => void;
    message?: ReactNode;
}) {
    const added = LAMP_PLAN.filter(step => photos[step.kind]).length, done = added === LAMP_PLAN.length;
    const take = camera ? "Take" : "Choose";
    return <section className={styles.lamp} aria-labelledby="lamp-step"><div className={styles.layout} data-done={done || undefined}>
        <div className={styles.head}>
            <h1 id="lamp-step" tabIndex={-1} ref={focusOnce}>Two lamp photos <span>for a 10</span></h1>
            <p role="status">{done ? "Both photos are in. We'll check them for scratches, print lines and dents, then give you the grade."
                : added ? "One photo is in. Add the other one so we can check the card from both sides."
                    : "Your card looks clean so far. A lamp from the side shows hairline scratches, print lines and small dents that flat light hides."}</p>
        </div>
        <ol className={styles.steps}>{LAMP_PLAN.map((step, index) => {
            const photo = photos[step.kind];
            return <li key={step.kind} className={styles.step} data-done={photo ? true : undefined}>
                <div className={styles.picture}>{photo ? <img src={photo} alt={`Your card, ${step.title.toLowerCase()}`} /> : <LampDrawing right={step.kind === "lamp-right"} />}</div>
                <div className={styles.text}>
                    <div><strong>{index + 1}. {step.title}</strong>{!photo && <p>{HOW[index]}</p>}</div>
                    {photo && <div className={styles.added}><span><CheckIcon /> Added</span>
                        <button type="button" className={guide.photoAction} disabled={busy} aria-label={`Retake ${step.title.toLowerCase()}`} onClick={() => onTake(step.kind)}>Retake</button></div>}
                </div>
            </li>;
        })}</ol>
        <div className={styles.go}>
            {done ? <button type="button" className={guide.primary} disabled={busy} onClick={onFinish}>Finish my grade</button>
                : <button type="button" className={guide.primary} disabled={busy} onClick={() => onTake()}>{busy ? "Reading photos…" : added ? `${take} the other photo` : camera ? "Take the lamp photos" : "Choose lamp photos"}</button>}
            {!done && <>
                <button type="button" className={guide.secondary} disabled={busy} onClick={onSkip}>Finish without them</button>
                <p>Without them, the highest grade is a 9.</p>
            </>}
            {message}
        </div>
    </div></section>;
}

/** The step replaces the page's content, so a screen reader starts at its heading. */
const focusOnce = (heading: HTMLHeadingElement | null) => heading?.focus();

/** Seen from the side: the lamp low beside the card, the phone straight above it. */
function LampDrawing({ right }: { right: boolean }) {
    const light = right ? "lamp-light-right" : "lamp-light-left";
    return <svg viewBox="0 0 320 180" aria-hidden="true" focusable="false">
        <defs><linearGradient id={light} x1="0" x2="1"><stop offset="0" stopColor="var(--foil-gold)" stopOpacity=".75" /><stop offset="1" stopColor="var(--foil-gold)" stopOpacity="0" /></linearGradient></defs>
        <g transform={right ? "translate(320 0) scale(-1 1)" : undefined}>
            <path d="M66 74 L292 118 L292 146 L60 146 Z" fill={`url(#${light})`} />
            <rect x="24" y="146" width="272" height="4" rx="2" fill="var(--border-control)" />
            <path d="M42 146 V104 L62 72" fill="none" stroke="var(--text-soft)" strokeWidth="5" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M28 146 H56" stroke="var(--text-soft)" strokeWidth="6" strokeLinecap="round" />
            <path d="M50 52 L84 72 L66 92 Q46 78 50 52Z" fill="var(--foil-gold)" />
            <rect x="138" y="138" width="96" height="8" rx="2" fill="var(--section-grade)" />
        </g>
        <g transform={right ? "translate(-52 0)" : undefined}>
            <rect x="152" y="26" width="68" height="12" rx="5" fill="var(--text)" />
            <path d="M186 48 V124" stroke="var(--text-muted)" strokeWidth="2.5" strokeDasharray="5 6" />
            <path d="M180 118 L186 126 L192 118" fill="none" stroke="var(--text-muted)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
        </g>
    </svg>;
}
