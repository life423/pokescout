import type { ReactNode } from "react";
import { BACK_CORNER_PLAN, type Corner, type ShotKind } from "../../../../shared/scanner/capture-plan.ts";
import { CheckIcon } from "./icons.tsx";
import guide from "./GradeGuide.module.css";
import styles from "./CloseUpStep.module.css";

const STEPS = BACK_CORNER_PLAN.map(step => ({ kind: step.kind, corner: step.corner!, name: step.title.replace(/^Back, (.)/, (_, first: string) => first.toUpperCase()) }));

/** Asked for when a holder hides small wear: the four back corners, close up, each with the edges beside it. The card stays in its holder. */
export function CloseUpStep({ photos, camera, busy, onTake, onFinish, onAgain, message }: {
    photos: Partial<Record<ShotKind, string>>;
    /** True on a phone or tablet with a camera; a computer chooses files instead. */
    camera: boolean;
    busy: boolean;
    /** Take or choose photos: one corner's when named, otherwise whichever are missing. */
    onTake: (kind?: ShotKind) => void;
    onFinish: () => void;
    onAgain: () => void;
    message?: ReactNode;
}) {
    const added = STEPS.filter(step => photos[step.kind]).length, left = STEPS.length - added, take = camera ? "Take" : "Choose";
    return <section className={styles.closeUps} aria-labelledby="close-up-step"><div className={styles.layout}>
        <div className={styles.head}>
            <h1 id="close-up-step" tabIndex={-1} ref={focusOnce}>Four close-ups <span>of the back</span></h1>
            <p role="status">{!left ? "All four are in. We'll check the corners and edges, then give you the grade."
                : added ? `${added} of 4 added. Fill the picture with one corner and the edges beside it.`
                    : "Leave the card in its holder. Plastic can hide small wear in a full photo, so fill each picture with one corner and the edges beside it."}</p>
        </div>
        <ol className={styles.steps}>{STEPS.map(({ kind, corner, name }) => {
            const photo = photos[kind];
            return <li key={kind} className={styles.step} data-done={photo ? true : undefined}>
                <div className={styles.picture}>{photo ? <img src={photo} alt={`Your card's back, ${name.toLowerCase()} corner`} /> : <CornerDrawing corner={corner} />}{photo && <span className={styles.check}><CheckIcon /></span>}</div>
                <div className={styles.text}><strong>{name}</strong>
                    {photo && <button type="button" className={guide.photoAction} disabled={busy} aria-label={`Retake the ${name.toLowerCase()} close-up`} onClick={() => onTake(kind)}>Retake</button>}</div>
            </li>;
        })}</ol>
        <div className={styles.go}>
            {!left ? <button type="button" className={guide.primary} disabled={busy} onClick={onFinish}>Finish my grade</button> : <>
                <button type="button" className={guide.primary} disabled={busy} onClick={() => onTake()}>{busy ? "Reading photos…" : added ? `${take} the other ${left === 1 ? "one" : left}` : `${take} the close-ups`}</button>
                <button type="button" className={guide.secondary} disabled={busy} onClick={onAgain}>Start over</button>
                <p>You weren't charged for this.</p>
            </>}
            {message}
        </div>
    </div></section>;
}

const focusOnce = (heading: HTMLHeadingElement | null) => heading?.focus();

/** One corner of the card's back inside a clear holder, with the two edges beside it marked. */
function CornerDrawing({ corner }: { corner: Corner }) {
    const flip = `translate(${corner.endsWith("right") ? 320 : 0} ${corner.startsWith("bottom") ? 200 : 0}) scale(${corner.endsWith("right") ? -1 : 1} ${corner.startsWith("bottom") ? -1 : 1})`;
    return <svg viewBox="0 0 320 200" preserveAspectRatio="xMidYMid slice" aria-hidden="true" focusable="false"><g transform={flip}>
        <path d="M34 220 V44 Q34 24 54 24 H340 V220 Z" fill="var(--surface-raised)" stroke="var(--border-control)" strokeWidth="2.5" />
        <path d="M76 220 V80 Q76 62 94 62 H340 V220 Z" fill="var(--section-grade)" opacity=".32" />
        <path d="M112 220 V98 H340 V220 Z" fill="var(--surface-panel)" opacity=".55" />
        <path d="M76 182 V80 Q76 62 94 62 H284" fill="none" stroke="var(--section-grade)" strokeWidth="7" strokeLinecap="round" />
    </g></svg>;
}
