import { useId, useState } from "react";
import { FLIP_DEFAULTS, type FlipSettings } from "../../../../shared/calculators/market.ts";
import type { FlipCosts as Costs } from "../../../../shared/calculators/costs.ts";
import { dollars, parseDollars, parsePercent, percent } from "./format.ts";
import styles from "./Flips.module.css";

interface Field { name: string; label: string; hint?: string; money?: boolean; get: (costs: Costs) => number; set: (costs: Costs, value: number) => Costs }
const rate = (key: "purchaseTaxRate" | "feeRate" | "buyerTaxRate" | "promotedRate"): Pick<Field, "name" | "get" | "set"> => ({ name: key, get: costs => costs[key], set: (costs, value) => ({ ...costs, [key]: value }) });
const postage = (kind: "raw" | "graded"): Pick<Field, "name" | "get" | "set" | "money"> => ({ name: kind, money: true, get: costs => costs.shipOutCents[kind], set: (costs, value) => ({ ...costs, shipOutCents: { ...costs.shipOutCents, [kind]: value } }) });
const PARTS: { title: string; fields: Field[] }[] = [
    { title: "When you buy", fields: [{ ...rate("purchaseTaxRate"), label: "Sales tax" }] },
    { title: "When you sell", fields: [
        { ...rate("feeRate"), label: "eBay fee", hint: "Plus 40¢ an order. This is eBay's rate for trading cards." },
        { ...rate("buyerTaxRate"), label: "Buyer's sales tax", hint: "eBay's fee counts it. This is the US average." },
        { ...postage("raw"), label: "Send a raw card" },
        { ...postage("graded"), label: "Send a slab" },
        { ...rate("promotedRate"), label: "Promoted listing" },
    ] },
];

/** Taxes, fees and postage. A good value counts as it's typed; leaving a box with a bad one brings back the last good one. */
export function FlipCosts({ costs, onChange }: { costs: Costs; onChange: (costs: FlipSettings["costs"]) => void }) {
    const [typed, setTyped] = useState<{ name: string; text: string } | null>(null), id = useId();
    const field = ({ name, label, hint, money, get, set }: Field) => {
        const parse = money ? parseDollars : parsePercent, text = typed?.name === name ? typed.text : (money ? dollars : percent)(get(costs));
        const bad = parse(text) === null, help = bad ? money ? "Enter an amount like $6" : "Enter a percent from 0 to 99" : hint;
        return <div key={name} className={styles.setting} data-keyboard-top>
            <label htmlFor={`${id}-${name}`}>{label}{help && <small id={`${id}-${name}-hint`} data-error={bad || undefined}>{help}</small>}</label>
            <input id={`${id}-${name}`} inputMode="decimal" autoComplete="off" value={text} aria-invalid={bad || undefined} aria-describedby={help ? `${id}-${name}-hint` : undefined}
                onChange={event => { setTyped({ name, text: event.target.value }); const value = parse(event.target.value); if (value !== null) onChange(set(costs, value)); }}
                onBlur={() => setTyped(null)} />
        </div>;
    };
    return <div className={styles.settings}>
        {PARTS.map(({ title, fields }) => <section key={title}><h3>{title}</h3>{fields.map(field)}</section>)}
        {JSON.stringify(costs) !== JSON.stringify(FLIP_DEFAULTS.costs) && <button type="button" className={styles.link} onClick={() => { setTyped(null); onChange(FLIP_DEFAULTS.costs); }}>Use the usual costs</button>}
    </div>;
}
