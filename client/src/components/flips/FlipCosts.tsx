import { useId, useState } from "react";
import { FLIP_DEFAULTS, type FlipSettings } from "../../../../shared/calculators/market.ts";
import type { FlipCosts as Costs } from "../../../../shared/calculators/costs.ts";
import { dollars, parseDollars, parsePercent, percent } from "./format.ts";
import { useEntry } from "./useEntry.ts";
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

function CostField({ field: { label, hint, money, get, set }, costs, onChange }: { field: Field; costs: Costs; onChange: (costs: Costs) => void }) {
    const id = useId(), entry = useEntry(get(costs), money ? parseDollars : parsePercent, value => onChange(set(costs, value)));
    const help = entry.bad ? money ? "Enter an amount like $6" : "Enter a percent from 0 to 99" : hint;
    return <div className={styles.setting} data-keyboard-top>
        <label htmlFor={id}>{label}{help && <small id={`${id}-hint`} data-error={entry.bad || undefined}>{help}</small>}</label>
        <input id={id} inputMode="decimal" autoComplete="off" value={entry.text ?? (money ? dollars : percent)(get(costs))} aria-invalid={entry.bad || undefined} aria-describedby={help ? `${id}-hint` : undefined}
            onChange={event => entry.type(event.target.value)} onBlur={entry.leave} />
    </div>;
}

/** Taxes, fees and postage. */
export function FlipCosts({ costs, onChange }: { costs: Costs; onChange: (costs: FlipSettings["costs"]) => void }) {
    const [resets, setResets] = useState(0);
    return <div className={styles.settings}>
        {PARTS.map(({ title, fields }) => <section key={title}><h3>{title}</h3>{fields.map(field => <CostField key={`${field.name}-${resets}`} field={field} costs={costs} onChange={onChange} />)}</section>)}
        {JSON.stringify(costs) !== JSON.stringify(FLIP_DEFAULTS.costs) && <button type="button" className={styles.link} onClick={() => { setResets(resets + 1); onChange(FLIP_DEFAULTS.costs); }}>Use the usual costs</button>}
    </div>;
}
