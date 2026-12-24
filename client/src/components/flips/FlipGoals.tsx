import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { FlipSettings } from "../../../../shared/calculators/market.ts";
import { FLIP_CONDITIONS, flipConditions, type FlipCondition } from "../../../../shared/flips.ts";
import { CONDITION_NAMES } from "../../../../shared/photo-grade.ts";
import { usePhone } from "../../phone.ts";
import { useDialog } from "../../useDialog.ts";
import { FlipCosts } from "./FlipCosts.tsx";
import { dollars, parseDollars, parsePercent, wait, wholePercent } from "./format.ts";
import { Icon } from "./parts.tsx";
import { useEntry } from "./useEntry.ts";
import styles from "./FlipGoals.module.css";

const PROFITS = [1000, 2000, 5000, 10000], RETURNS = [.1, .2, .3, .5], WAITS = [30, 90, 180];
/** How far down the sheet has to be pulled before letting go closes it. */
const PULL_TO_CLOSE = 70;

export interface GoalsProps {
    settings: FlipSettings;
    onSettings: (settings: FlipSettings) => void;
    /** The conditions to look for; none means any. Undefined for slabs, where the grade already says it. */
    conditions?: readonly FlipCondition[];
    onConditions: (conditions: FlipCondition[]) => void;
}

/** The choices for one goal, with a box for any other amount. */
function Amounts({ name, options, value, show, parse, onPick }: { name: string; options: readonly number[]; value: number; show: (value: number) => string; parse: (text: string) => number | null; onPick: (value: number) => void }) {
    const entry = useEntry(value, parse, onPick), other = !options.includes(value), id = useId();
    return <><div className={styles.options} role="group" aria-label={name}>
        {options.map(option => <button key={option} type="button" aria-pressed={option === value} onClick={() => { entry.clear(); onPick(option); }}>{show(option)}+</button>)}
        <input name={name} aria-label={`${name}, another amount`} placeholder="Other" inputMode="decimal" autoComplete="off" value={entry.text ?? (other ? show(value) : "")} aria-invalid={entry.bad || undefined} aria-describedby={entry.bad ? id : undefined} data-chosen={other || undefined}
            onChange={event => entry.type(event.target.value)} onBlur={entry.leave} />
    </div>{entry.bad && <p id={id} className={styles.wrong} role="alert">Enter an amount like {show(options[1]!)}.</p>}</>;
}
type Targets = FlipSettings["targets"];
type Change = (change: Partial<Targets>) => void;
const Profit = ({ targets, onPick }: { targets: Targets; onPick: Change }) => <Amounts name="Make at least" options={PROFITS} value={targets.minProfitCents} show={dollars} parse={parseDollars} onPick={minProfitCents => onPick({ minProfitCents })} />;
const Return = ({ targets, onPick }: { targets: Targets; onPick: Change }) => <Amounts name="Return on what you pay" options={RETURNS} value={targets.minReturn} show={wholePercent} parse={parsePercent} onPick={minReturn => onPick({ minReturn })} />;
const Wait = ({ targets, onPick }: { targets: Targets; onPick: Change }) => <div className={styles.options} role="group" aria-label="Sold within">
    {WAITS.map(days => <button key={days} type="button" aria-pressed={days === targets.sellWithinDays} onClick={() => onPick({ sellWithinDays: days })}>{wait(days)}</button>)}</div>;

const flipped = (chosen: readonly FlipCondition[], code: FlipCondition) => flipConditions(FLIP_CONDITIONS.filter(entry => entry === code ? !chosen.includes(code) : chosen.includes(entry)));
/** Every condition in one row. Shows the codes collectors use where the names don't fit. */
function Conditions({ chosen, onPick, className }: { chosen: readonly FlipCondition[]; onPick: (conditions: FlipCondition[]) => void; className?: string }) {
    return <div className={className} role="group" aria-label="Condition">
        <button type="button" aria-pressed={!chosen.length} onClick={() => onPick([])}>Any<span className={styles.long}> condition</span></button>
        {FLIP_CONDITIONS.map(code => <button key={code} type="button" aria-pressed={chosen.includes(code)} aria-label={CONDITION_NAMES[code]} title={CONDITION_NAMES[code]} onClick={() => onPick(flipped(chosen, code))}>
            <span className={styles.long}>{CONDITION_NAMES[code]}</span><span className={styles.short}>{code}</span></button>)}
    </div>;
}

/** A button whose choices open right under it, over the page, so opening them moves nothing. */
export function Pop({ label, title, className = styles.word, wide = false, children }: { label: ReactNode; title: string; className?: string; wide?: boolean; children: ReactNode }) {
    const [open, setOpen] = useState(false), spot = useRef<HTMLSpanElement>(null), panel = useRef<HTMLDivElement>(null), id = useId();
    useEffect(() => {
        if (!open) return;
        const outside = (event: Event) => { if (!spot.current?.contains(event.target as Node)) setOpen(false); };
        const escape = (event: KeyboardEvent) => { if (event.key === "Escape") { setOpen(false); spot.current?.querySelector("button")?.focus(); } };
        // Keep the panel inside the viewport: flip above when there's more room there, cap height to scroll, and slide left near the right edge.
        const place = () => {
            const element = panel.current, anchor = spot.current;
            if (!element || !anchor) return;
            element.style.translate = "";
            element.style.top = "";
            element.style.bottom = "";
            element.style.maxHeight = "";
            const trigger = anchor.getBoundingClientRect(), edge = 16, gap = 8;
            const below = window.innerHeight - trigger.bottom - gap - edge;
            const above = trigger.top - gap - edge;
            const natural = element.scrollHeight;
            if (natural > below && above > below) {
                element.style.top = "auto";
                element.style.bottom = `calc(100% + ${gap}px)`;
                if (natural > above) element.style.maxHeight = `${Math.max(120, Math.floor(above))}px`;
            } else if (natural > below) {
                element.style.maxHeight = `${Math.max(120, Math.floor(below))}px`;
            }
            const { left, right } = element.getBoundingClientRect(), over = right - (document.documentElement.clientWidth - edge);
            if (over > 0) element.style.translate = `${-Math.min(over, left - edge)}px`;
        };
        place();
        const resized = new ResizeObserver(place);
        if (panel.current) resized.observe(panel.current);
        window.addEventListener("resize", place);
        document.addEventListener("pointerdown", outside);
        document.addEventListener("focusin", outside);
        document.addEventListener("keydown", escape);
        return () => { resized.disconnect(); window.removeEventListener("resize", place); document.removeEventListener("pointerdown", outside); document.removeEventListener("focusin", outside); document.removeEventListener("keydown", escape); };
    }, [open]);
    return <span ref={spot} className={styles.spot}>
        <button type="button" className={className} aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen(!open)}>{label}</button>
        {open && <div ref={panel} id={id} className={styles.pop} data-wide={wide || undefined} role="group" aria-label={title}><b>{title}</b>{children}</div>}
    </span>;
}

/** What counts as a flip, beside the search box: the goals open under their own words, and every condition is already in view.
 * A choice counts as soon as it's made. On a phone it's one button that says what's set and opens the sheet. */
export function FlipGoals({ settings, onSettings, conditions, onConditions }: GoalsProps) {
    const phone = usePhone(), [sheet, setSheet] = useState(false), { targets } = settings;
    const pick: Change = change => onSettings({ ...settings, targets: { ...targets, ...change } });
    if (phone) return <>
        <GoalsButton settings={settings} conditions={conditions} onOpen={() => setSheet(true)} />
        {sheet && <GoalsSheet settings={settings} onSettings={onSettings} conditions={conditions} onConditions={onConditions} onClose={() => setSheet(false)} />}
    </>;
    const word = (text: string) => <>{text}<i aria-hidden="true" /></>;
    return <div className={styles.line} role="group" aria-label="What counts as a flip">
        <div className={styles.words}>
            <Pop title="Make at least" label={word(`Make ${dollars(targets.minProfitCents)}+`)}><Profit targets={targets} onPick={pick} /></Pop>
            <Pop title="Return on what you pay" label={word(`${wholePercent(targets.minReturn)}+ return`)}><Return targets={targets} onPick={pick} /></Pop>
            <Pop title="Sold within" label={word(`In ${wait(targets.sellWithinDays)}`)}><Wait targets={targets} onPick={pick} /></Pop>
            <Pop title="Taxes, fees and postage" label={word("Fees")} wide><FlipCosts costs={settings.costs} onChange={costs => onSettings({ ...settings, costs })} /></Pop>
        </div>
        {conditions && <Conditions className={styles.segment} chosen={conditions} onPick={onConditions} />}
    </div>;
}

/** The way to the costs from a card's own page. */
export function CostsButton({ className, ...props }: GoalsProps & { className?: string }) {
    const phone = usePhone(), [sheet, setSheet] = useState(false), label = <><Icon name="sliders" size={18} />Change your costs</>;
    if (!phone) return <Pop title="Taxes, fees and postage" label={label} className={className} wide><FlipCosts costs={props.settings.costs} onChange={costs => props.onSettings({ ...props.settings, costs })} /></Pop>;
    return <><button type="button" className={className} aria-haspopup="dialog" onClick={() => setSheet(true)}>{label}</button>{sheet && <GoalsSheet {...props} costsOpen onClose={() => setSheet(false)} />}</>;
}

function GoalsButton({ settings: { targets }, conditions, onOpen }: Pick<GoalsProps, "settings" | "conditions"> & { onOpen: () => void }) {
    const wear = conditions && (conditions.length > 2 ? `${conditions[0]} +${conditions.length - 1}` : conditions.join(", ") || "Any");
    const spoken = [`${dollars(targets.minProfitCents)} or more`, `${wholePercent(targets.minReturn)} or more`, wait(targets.sellWithinDays), ...(conditions ? [conditions.map(code => CONDITION_NAMES[code]).join(" or ") || "any condition"] : [])];
    return <button type="button" className={styles.pill} onClick={onOpen} aria-label={`Change what counts as a flip: ${spoken.join(", ")}`} aria-haspopup="dialog"><Icon name="sliders" size={18} />
        <span>{dollars(targets.minProfitCents)}+</span><span>{wholePercent(targets.minReturn)}+</span><span>{wait(targets.sellWithinDays).replace(/ months?/, " mo")}</span>{wear && <span>{wear}</span>}</button>;
}
/** The choices in a sheet from the bottom of the phone. Nothing changes until Apply; closing it any other way keeps what was set. */
function GoalsSheet({ settings, onSettings, conditions, onConditions, costsOpen = false, onClose }: GoalsProps & { costsOpen?: boolean; onClose: () => void }) {
    const panel = useRef<HTMLDivElement>(null), [draft, setDraft] = useState(settings), [wear, setWear] = useState(conditions && [...conditions]);
    const from = useRef<number | null>(null), [pull, setPull] = useState(0);
    useDialog(true, panel, onClose);
    const { targets } = draft, pick: Change = change => setDraft({ ...draft, targets: { ...targets, ...change } });
    const letGo = (close: boolean) => { if (from.current === null) return; from.current = null; if (close) onClose(); else setPull(0); };
    const apply = () => {
        // A box that needs correcting keeps the sheet open and gets the cursor.
        const bad = panel.current?.querySelector<HTMLElement>("[aria-invalid]");
        if (bad) { bad.closest("details")?.setAttribute("open", ""); bad.focus(); return; }
        onSettings(draft);
        if (wear) onConditions(wear);
        onClose();
    };
    return <div className={styles.over}>
        <div className={styles.scrim} onClick={onClose} />
        <div ref={panel} className={styles.sheet} role="dialog" aria-modal="true" aria-label="What counts as a flip" style={pull ? { translate: `0 ${pull}px`, transition: "none" } : undefined}>
            <div className={styles.sheetHead}
                onPointerDown={event => { if ((event.target as Element).closest("button")) return; from.current = event.clientY; event.currentTarget.setPointerCapture(event.pointerId); }}
                onPointerMove={event => { if (from.current !== null) setPull(Math.max(0, event.clientY - from.current)); }}
                onPointerUp={() => letGo(pull > PULL_TO_CLOSE)} onPointerCancel={() => letGo(false)}>
                <h2>What counts as a flip</h2><button type="button" onClick={onClose} aria-label="Close">×</button></div>
            <div className={styles.sheetBody}>
                {wear && <><b>Condition</b><Conditions className={styles.tiles} chosen={wear} onPick={setWear} /></>}
                <b>Make at least</b><Profit targets={targets} onPick={pick} />
                <b>Return on what you pay</b><Return targets={targets} onPick={pick} />
                <b>Sold within</b><Wait targets={targets} onPick={pick} />
                <details open={costsOpen || undefined}><summary>Taxes, fees and postage<i aria-hidden="true" /></summary><FlipCosts costs={draft.costs} onChange={costs => setDraft({ ...draft, costs })} /></details>
            </div>
            <div className={styles.sheetFoot}><button type="button" onClick={apply}>Apply</button></div>
        </div>
    </div>;
}
