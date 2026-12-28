import { CONDITION_CODES, CONDITION_NAMES } from "../../../../shared/photo-grade.ts";
import type { MoverCondition, MoverDirection, MoverRow, MoverWindow } from "../../../../shared/movers/types.ts";
import { cardName, detailText, dollars, money, percent, salesFor, sparkPoints } from "./format.ts";
import { Thumb } from "./Thumb.tsx";
import styles from "./MoversPage.module.css";

// What the Movers page and Check value's start screen both show: a ranked card, and the gainers or losers switch.
// Both sit inside `.page` with a data-direction, which sets their color and, by its width, their columns.

const ARROWS: Record<MoverDirection, string> = { up: "M6 2l5 8H1z", down: "M6 10L1 2h10z" };
export const DIRECTION_LABELS: Record<MoverDirection, string> = { up: "Gainers", down: "Losers" };

export function Arrow({ direction, size = 12 }: { direction: MoverDirection; size?: number }) {
    return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 12 12"><path d={ARROWS[direction]} fill="currentColor" /></svg>;
}

export function DirectionTabs({ value, onChange }: { value: MoverDirection; onChange: (direction: MoverDirection) => void }) {
    return <div className={styles.segment} role="group" aria-label="Direction">
        {(["up", "down"] as const).map(direction => <button key={direction} type="button" data-direction={direction} aria-pressed={value === direction} onClick={() => onChange(direction)}>
            <Arrow direction={direction} size={10} />{DIRECTION_LABELS[direction]}
        </button>)}
    </div>;
}

function Spark({ values, className }: { values?: number[]; className: string }) {
    const points = sparkPoints(values);
    if (!points) return <span className={className} aria-hidden="true" />;
    return <svg className={className} viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
        <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>;
}

/** What a screen reader says for a row. */
export const rowLabel = (row: MoverRow, place: number) => `No. ${place}. ${cardName(row)}, ${detailText(row)}: ${percent(row.changePct)}, ${money(row.previousPrice)} to ${money(row.price)}`;

/** A row's columns, inside its `.row` button. */
export function MoverCells({ row, place, direction, window }: { row: MoverRow; place: number; direction: MoverDirection; window: MoverWindow }) {
    return <>
        <span className={styles.rank}>{place}</span>
        <Thumb className={styles.thumb} row={row} />
        <span className={styles.cardText}>
            <strong title={cardName(row)}>{cardName(row)}</strong>
            <span className={styles.muted} title={detailText(row)}>{detailText(row)}</span>
        </span>
        <Spark values={row.spark} className={styles.colSpark} />
        <span className={styles.priced}>
            <span className={styles.colPrice}>{money(row.price)}<span className={styles.phoneUsd}> {dollars(row.changeUsd)}</span></span>
            <strong className={styles.colPct}><Arrow direction={direction} size={10} />{percent(row.changePct)}</strong>
        </span>
        <span className={styles.colUsd}>{dollars(row.changeUsd)}</span>
        <span className={styles.colSales}>{salesFor(row, window)}</span>
    </>;
}

export function ConditionSwitch({ value, onChange }: { value: MoverCondition; onChange: (condition: MoverCondition) => void }) {
    return <select className={styles.conditionSwitch} aria-label="Mover condition" value={value}
        onChange={event => onChange(event.currentTarget.value as MoverCondition)}>
        <option value="all">All conditions</option>
        {CONDITION_CODES.map(code => <option key={code} value={code}>{CONDITION_NAMES[code]} ({code})</option>)}
    </select>;
}
