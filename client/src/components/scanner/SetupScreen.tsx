import type { Dispatch } from "react";
import { durationText, type Holder } from "../../../../shared/scanner/capture-plan.ts";
import type { CaptureAction, CaptureState } from "../../../../shared/scanner/capture-session.ts";
import { CloseIcon } from "./icons.tsx";
import styles from "./GuidedCapture.module.css";

const OPTIONS: { holder: Holder; title: string; note: string }[] = [
    { holder: "none", title: "Nothing, bare card", note: "Best for condition: front, back and corners" },
    { holder: "penny-sleeve", title: "Penny sleeve", note: "Fine for most checks" },
    { holder: "top-loader", title: "Top loader or magnetic case", note: "Corners and edges are harder to judge" },
    { holder: "slab", title: "Graded slab", note: "The label, then the front and back" },
];
/** A hard holder is one choice on screen; a magnetic case is photographed the same way as a top loader. */
const shown = (holder: Holder): Holder => holder === "magnetic-case" ? "top-loader" : holder;

export function SetupScreen({ state, dispatch, onClose }: { state: CaptureState; dispatch: Dispatch<CaptureAction>; onClose: () => void }) {
    const count = state.plan.length, needed = state.holder === "slab" ? "Only the label is needed: tap Done any time after it." : count > 2 ? "The front and back are needed: tap Done any time after them." : "Both are needed.";
    return <div className={styles.screen}>
        <header className={styles.top}>
            <button type="button" className={styles.round} onClick={onClose} aria-label="Close camera"><CloseIcon /></button>
            <p className={styles.title}>Check condition</p>
            <span className={styles.spacer} />
        </header>
        <div className={styles.pane}>
            <div className={styles.column}>
                <h2 className={styles.heading} id="holder-heading">What is the card in?</h2>
                <p className={styles.muted}>Pick what you're holding. The steps change to match it.</p>
                <div className={styles.options} role="radiogroup" aria-labelledby="holder-heading">
                    {OPTIONS.map(option => {
                        const on = shown(state.holder) === option.holder;
                        return <button key={option.holder} type="button" role="radio" aria-checked={on} className={styles.option} data-on={on || undefined}
                            onClick={() => dispatch({ type: "choose", holder: option.holder })}>
                            <span className={styles.holderIcon} data-holder={option.holder} aria-hidden="true" />
                            <span><span className={styles.optionTitle}>{option.title}</span><span className={styles.optionNote}>{option.note}</span></span>
                        </button>;
                    })}
                </div>
                {state.holder !== "slab" && <label className={styles.toggle}>
                    <span><span className={styles.optionTitle}>Holo or shiny card</span>
                        <span className={styles.optionNote}>{state.holder === "top-loader" || state.holder === "magnetic-case" ? "Tilt photos need the card out of the holder" : "Adds a tilt photo to catch scratches in the foil"}</span></span>
                    <input type="checkbox" role="switch" className={styles.switch} checked={state.holo} onChange={event => dispatch({ type: "choose", holo: event.target.checked })} />
                </label>}
                <p className={styles.label}>{count} photo{count === 1 ? "" : "s"} recommended, {durationText(count)}. {needed}</p>
                <ul className={styles.steps} aria-label="Recommended photos">{state.plan.map(step => <li key={step.kind}>{step.shortLabel}</li>)}</ul>
                <button type="button" className={styles.primary} onClick={() => dispatch({ type: "start", at: new Date().toISOString() })}>Start</button>
            </div>
        </div>
    </div>;
}
