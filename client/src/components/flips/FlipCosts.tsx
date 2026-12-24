import { useId, useState, type FormEvent } from "react";
import { FLIP_DEFAULTS, type FlipSettings } from "../../../../shared/calculators/market.ts";
import { dollars, parseDollars, parsePercent, percent, wait } from "./format.ts";
import styles from "./Flips.module.css";

const WAITS = [30, 90, 180];
type Draft = Record<"profit" | "return" | "tax" | "fee" | "buyerTax" | "raw" | "graded" | "promoted", string> & { days: number };
const draftOf = ({ costs, targets }: FlipSettings): Draft => ({
    profit: dollars(targets.minProfitCents), return: percent(targets.minReturn), days: targets.sellWithinDays,
    tax: percent(costs.purchaseTaxRate), fee: percent(costs.feeRate), buyerTax: percent(costs.buyerTaxRate),
    raw: dollars(costs.shipOutCents.raw), graded: dollars(costs.shipOutCents.graded), promoted: percent(costs.promotedRate),
});

type Field = Exclude<keyof Draft, "days">;
const MONEY: readonly Field[] = ["profit", "raw", "graded"];

/** The goals and costs form inside its drawer. Mounted fresh each time the drawer opens. */
export function FlipCosts({ settings, onSave }: { settings: FlipSettings; onSave: (settings: FlipSettings) => void }) {
    const [draft, setDraft] = useState(() => draftOf(settings));
    const [checked, setChecked] = useState(false);
    const [costsOpen, setCostsOpen] = useState(false);
    const id = useId();
    const value = (name: Field) => MONEY.includes(name) ? parseDollars(draft[name]) : parsePercent(draft[name]);
    const field = (name: Field, label: string, hint?: string) => {
        const bad = checked && value(name) === null;
        return <div className={styles.setting} data-keyboard-top={bad || undefined}>
            <label htmlFor={`${id}-${name}`}>{label}{(bad || hint) && <small id={`${id}-${name}-hint`} data-error={bad || undefined}>{bad ? MONEY.includes(name) ? "Enter an amount like $20" : "Enter a percent from 0 to 99" : hint}</small>}</label>
            <input id={`${id}-${name}`} inputMode="decimal" autoComplete="off" value={draft[name]} aria-invalid={bad || undefined} aria-describedby={bad || hint ? `${id}-${name}-hint` : undefined}
                onChange={event => setDraft({ ...draft, [name]: event.target.value })} />
        </div>;
    };
    function save(event: FormEvent<HTMLFormElement>) {
        event.preventDefault();
        const [profit, goal, tax, fee, buyerTax, raw, graded, promoted] = (["profit", "return", "tax", "fee", "buyerTax", "raw", "graded", "promoted"] as const).map(value);
        if (profit === null || goal === null || tax === null || fee === null || buyerTax === null || raw === null || graded === null || promoted === null) {
            setChecked(true);
            // A value that needs fixing is never left folded away.
            if ([tax, fee, buyerTax, raw, graded, promoted].includes(null)) setCostsOpen(true);
            const form = event.currentTarget;
            requestAnimationFrame(() => {
                const bad = form.querySelector<HTMLElement>('[aria-invalid="true"]');
                bad?.focus({ preventScroll: true });
                // Its row says what to change, and the Save row covers the drawer's end.
                bad?.parentElement?.scrollIntoView({ block: "center" });
            });
            return;
        }
        onSave({
            costs: { ...settings.costs, purchaseTaxRate: tax, feeRate: fee, buyerTaxRate: buyerTax, promotedRate: promoted, shipOutCents: { raw, graded } },
            targets: { minProfitCents: profit, minReturn: goal, sellWithinDays: draft.days },
        });
    }
    return <form className={styles.settings} onSubmit={save} noValidate>
        <h3>Your goals</h3>
        {field("profit", "Make at least")}
        {field("return", "Return at least", "Profit as a share of what you pay")}
        <div className={styles.waits}><span id={`${id}-wait`}>Sold within</span>
            <div className={styles.segment} role="group" aria-labelledby={`${id}-wait`}>{WAITS.map(days => <button key={days} type="button" aria-pressed={draft.days === days} onClick={() => setDraft({ ...draft, days })}>{wait(days)}</button>)}</div></div>
        <details className={styles.costs} open={costsOpen} onToggle={event => setCostsOpen(event.currentTarget.open)}>
        <summary><span>Taxes, fees and postage<small>{draft.fee} eBay fee, plus tax and postage. Most people can leave these.</small></span></summary>
        <h3>When you buy</h3>
        {field("tax", "Sales tax")}
        <h3>When you sell</h3>
        {field("fee", "eBay fee", "Plus 40¢ an order. This is eBay's rate for trading cards.")}
        {field("buyerTax", "Buyer's sales tax", "eBay's fee counts it. This is the US average.")}
        {field("raw", "Send a raw card")}
        {field("graded", "Send a slab")}
        {field("promoted", "Promoted listing")}
        </details>
        <div className={styles.actions}><button type="submit" className={styles.primary}>Save</button>
            <button type="button" className={styles.secondary} onClick={() => { setChecked(false); setDraft(draftOf(FLIP_DEFAULTS)); }}>Reset</button></div>
    </form>;
}
