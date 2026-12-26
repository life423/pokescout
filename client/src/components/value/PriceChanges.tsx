import { dollars, money, percent } from "../movers/format.ts";
import { Arrow } from "../movers/parts.tsx";
import type { PriceChange } from "./price-change.ts";
import styles from "./PriceChanges.module.css";

const NAMES: Record<number, string> = { 7: "7 days", 30: "30 days", 90: "90 days", 365: "1 year" };
/** Smaller than this rounds to nothing. */
const FLAT = 0.05;
/** Whole dollars from $100 up, so four figures fit across a narrow phone. */
const short = (price: number) => price >= 100 ? "$" + Math.round(price).toLocaleString("en-US") : money(price);

/** How much the card's TCGplayer price has moved, one figure a stretch. `changes` is null while its prices load, and keeps its room. */
export function PriceChanges({ changes, condition, dayLabel }: { changes: PriceChange[] | null; condition: string; dayLabel: (day: string) => string }) {
    if (changes && !changes.length) return null;
    return <section className={styles.changes} aria-label="Price change" aria-busy={!changes || undefined}>
        <h4>TCGplayer price change <span>{condition}</span></h4>
        <dl>{changes ? changes.map(({ days, since, from, to, percent: moved }) => {
            const flat = Math.abs(moved) < FLAT, up = moved > 0;
            return <div key={days} data-move={flat ? undefined : up ? "up" : "down"} title={`${money(from)} on ${dayLabel(since)}, ${money(to)} now (${dollars(to - from)})`}>
                <dt>{NAMES[days]}</dt>
                <dd><strong>{flat ? "Same" : <><Arrow direction={up ? "up" : "down"} size={10} />{percent(moved)}</>}</strong><small>was {short(from)}</small></dd>
            </div>;
        }) : [0, 1, 2].map(index => <div key={index} className={styles.wait} aria-hidden="true"><dt>&nbsp;</dt><dd><strong>&nbsp;</strong><small>&nbsp;</small></dd></div>)}</dl>
    </section>;
}
