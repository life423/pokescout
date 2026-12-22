import { estimateRuns, evidenceText, runPoints, type EstimateDay, type EvidenceType } from "./estimate.ts";
import styles from "./PokescoutEstimate.module.css";

// The Pokescout estimate on the Value graph. Its line differs from the two source lines in shape as well as color:
// dashed where only sales back it, a hollow double line where checked live offers do, and nothing where there is no estimate.

/** Room for two whole dashes, so a single day still reads as dashed. */
const SHORTEST = 16;

function Stroke({ evidence, points }: { evidence: EvidenceType; points: string }) {
    return evidence === "sales" ? <polyline className={styles.sales} points={points} />
        : <><polyline className={styles.offers} points={points} /><polyline className={styles.core} points={points} /></>;
}

export function EstimateLine({ days, x, y, sides }: { days: EstimateDay[]; x: (date: string) => number; y: (price: number) => number; sides: [number, number] }) {
    const runs = estimateRuns(days);
    // Offers last, so a single day with checked offers still shows among sales-only days.
    return <g data-estimate="">{(["sales", "offers"] as const).map(evidence => runs.filter(run => run.evidence === evidence).map(run =>
        <g key={run.days[0]!.date} data-evidence={evidence} data-from={run.days[0]!.date} data-to={run.days.at(-1)!.date}>
            <Stroke evidence={evidence} points={runPoints(run, x, y, SHORTEST, sides).map(point => point.join()).join(" ")} />
        </g>))}</g>;
}

function EstimateKey({ evidence }: { evidence: EvidenceType }) {
    return <svg className={styles.key} viewBox="0 0 24 8" aria-hidden="true"><Stroke evidence={evidence} points="0,4 24,4" /></svg>;
}

/** The day's estimate in the graph's tooltip, or a plain line saying there isn't one. */
export function EstimateReading({ day, money }: { day: EstimateDay | undefined; money: (value: number) => string }) {
    return day ? <span><EstimateKey evidence={day.evidence} /><b>Pokescout estimate {money(day.price)}</b><small>{evidenceText(day)}</small></span>
        : <span><i />No Pokescout estimate</span>;
}

export function EstimateLegend({ days }: { days: EstimateDay[] }) {
    return <>
        <span><EstimateKey evidence="sales" />Pokescout estimate, recent sales only</span>
        <span><EstimateKey evidence="offers" />Pokescout estimate, backed by checked live offers</span>
        <span>{days.length ? "A gap in the Pokescout line means no estimate" : "No Pokescout estimate in this range"}</span>
    </>;
}
