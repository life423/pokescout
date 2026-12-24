import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { FLIP_DEFAULTS, type FlipPick, type FlipSettings } from "../../../../shared/calculators/market.ts";
import { useDialog } from "../../useDialog.ts";
import { dollars, parseDollars, parsePercent, percent, wait, wholePercent } from "./format.ts";
import { conditionLabel, settingsDiffer } from "./settings.ts";
import { Icon } from "./parts.tsx";
import styles from "./Flips.module.css";

const WAITS = [30, 90, 180];
const PILLS: { id: "all" | FlipPick | "graded"; label: string }[] = [
    { id: "all", label: "All" }, { id: "NM", label: "NM" }, { id: "LP", label: "LP" }, { id: "MP", label: "MP" }, { id: "graded", label: "Graded" },
];
type Draft = Record<"profit" | "return" | "tax" | "fee" | "buyerTax" | "raw" | "graded", string> & { days: number; conditions: FlipSettings["conditions"] };
const draftOf = ({ costs, targets, conditions }: FlipSettings): Draft => ({
    profit: dollars(targets.minProfitCents), return: percent(targets.minReturn), days: targets.sellWithinDays, conditions,
    tax: percent(costs.purchaseTaxRate), fee: percent(costs.feeRate), buyerTax: percent(costs.buyerTaxRate),
    raw: dollars(costs.shipOutCents.raw), graded: dollars(costs.shipOutCents.graded),
});

type Field = Exclude<keyof Draft, "days" | "conditions">;
const MONEY: readonly Field[] = ["profit", "raw", "graded"];

function chosen(conditions: FlipSettings["conditions"], id: "all" | FlipPick | "graded"): boolean {
    if (id === "all") return conditions === "all";
    if (id === "graded") return conditions === "graded";
    return conditions !== "all" && conditions !== "graded" && conditions.includes(id);
}

function toggle(conditions: FlipSettings["conditions"], id: "all" | FlipPick | "graded"): FlipSettings["conditions"] {
    if (id === "all" || id === "graded") return id;
    const current = conditions === "all" || conditions === "graded" ? [] : [...conditions];
    const next = current.includes(id) ? current.filter(item => item !== id) : [...current, id];
    return next.length ? next : "all";
}

/** Compact 40px strip: current rules on the left, Filters on the right. */
export function FilterStrip({ settings, onOpen }: { settings: FlipSettings; onOpen: () => void }) {
    const { minProfitCents, minReturn, sellWithinDays } = settings.targets;
    return <button type="button" className={styles.strip} onClick={onOpen}>
        <span className={styles.stripText}>{dollars(minProfitCents)}+ · {wholePercent(minReturn)} · {conditionLabel(settings.conditions)} · {wait(sellWithinDays)}</span>
        <span className={styles.filters}>
            <Icon name="sliders" size={18} />
            Filters
            {settingsDiffer(settings) && <i className={styles.dot} aria-label="Filters changed" />}
        </span>
    </button>;
}

/** Bottom sheet on a phone, centered panel on a laptop. */
export function FilterSheet({ open, settings, onClose, onApply }: { open: boolean; settings: FlipSettings; onClose: () => void; onApply: (settings: FlipSettings) => void }) {
    const panel = useRef<HTMLDivElement>(null);
    useDialog(open, panel, onClose);
    const [draft, setDraft] = useState(() => draftOf(settings));
    const [checked, setChecked] = useState(false);
    const [costsOpen, setCostsOpen] = useState(false);
    const id = useId();
    useEffect(() => { if (open) { setDraft(draftOf(settings)); setChecked(false); setCostsOpen(false); } }, [open, settings]);
    const value = (name: Field) => MONEY.includes(name) ? parseDollars(draft[name]) : parsePercent(draft[name]);
    const field = (name: Field, label: string, hint?: string) => {
        const bad = checked && value(name) === null;
        return <div className={styles.setting}>
            <label htmlFor={`${id}-${name}`}>{label}{(bad || hint) && <small id={`${id}-${name}-hint`} data-error={bad || undefined}>{bad ? MONEY.includes(name) ? "Enter an amount like $20" : "Enter a percent from 0 to 99" : hint}</small>}</label>
            <input id={`${id}-${name}`} inputMode="decimal" autoComplete="off" value={draft[name]} aria-invalid={bad || undefined} aria-describedby={bad || hint ? `${id}-${name}-hint` : undefined}
                onChange={event => setDraft({ ...draft, [name]: event.target.value })} />
        </div>;
    };
    function apply(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const [profit, goal, tax, fee, buyerTax, raw, graded] = (["profit", "return", "tax", "fee", "buyerTax", "raw", "graded"] as const).map(value);
        if (profit === null || goal === null || tax === null || fee === null || buyerTax === null || raw === null || graded === null) {
            setChecked(true);
            if ([tax, fee, buyerTax, raw, graded].includes(null)) setCostsOpen(true);
            requestAnimationFrame(() => panel.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus());
            return;
        }
        onApply({
            costs: { ...settings.costs, purchaseTaxRate: tax, feeRate: fee, buyerTaxRate: buyerTax, shipOutCents: { raw, graded } },
            targets: { minProfitCents: profit, minReturn: goal, sellWithinDays: draft.days },
            conditions: draft.conditions,
        });
    }
    if (!open) return null;
    return <div className={styles.sheetRoot}>
        <div className={styles.sheetScrim} onClick={onClose} />
        <div ref={panel} className={styles.sheet} role="dialog" aria-modal="true" aria-label="Filters">
            <div className={styles.sheetHead}><h2>Filters</h2><button type="button" className={styles.sheetClose} onClick={onClose} aria-label="Close">×</button></div>
            <form className={styles.settings} onSubmit={apply} noValidate>
                <h3>Condition</h3>
                <div className={styles.pills} role="group" aria-label="Condition">{PILLS.map(({ id, label }) =>
                    <button key={id} type="button" className={styles.pill} aria-pressed={chosen(draft.conditions, id)} onClick={() => setDraft({ ...draft, conditions: toggle(draft.conditions, id) })}>{label}</button>)}</div>
                <h3>Profit goals</h3>
                {field("profit", "Min $")}
                {field("return", "Min %", "Profit as a share of what you pay")}
                <div className={styles.waits}><span id={`${id}-wait`}>Sell within</span>
                    <div className={styles.segment} role="group" aria-labelledby={`${id}-wait`}>{WAITS.map(days => <button key={days} type="button" aria-pressed={draft.days === days} onClick={() => setDraft({ ...draft, days })}>{wait(days)}</button>)}</div></div>
                <details className={styles.costs} open={costsOpen} onToggle={event => setCostsOpen(event.currentTarget.open)}>
                    <summary><span>Costs<small>Fees, tax and postage. Most people can leave these.</small></span></summary>
                    {field("fee", "Fees", "Plus 40¢ an order. This is eBay's rate for trading cards.")}
                    {field("tax", "Tax")}
                    {field("buyerTax", "Buyer's sales tax", "eBay's fee counts it. This is the US average.")}
                    {field("raw", "Postage, raw card")}
                    {field("graded", "Postage, slab")}
                </details>
                <div className={styles.sheetActions}>
                    <button type="button" className={styles.secondary} onClick={() => { setChecked(false); setDraft(draftOf(FLIP_DEFAULTS)); }}>Reset</button>
                    <button type="submit" className={styles.primary}>Apply</button>
                </div>
            </form>
        </div>
    </div>;
}
