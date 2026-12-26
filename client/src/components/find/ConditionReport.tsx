import type { CSSProperties, ReactNode } from "react";
import type { AreaNote } from "../../../../shared/copy-evidence.ts";
import { SEVERITY_LABEL } from "./search-workflow.ts";
import styles from "./SearchListingCard.module.css";

/** Everything the closed card leaves out is told here, wear and warnings included. A row shows its photos in the gallery. */
export function ConditionReport<Row extends AreaNote>({ summary, areas, shown, onShow, photos }: { summary: string; areas: readonly Row[]; /** The area whose photos the gallery shows. */ shown: string; onShow: (row: Row) => void; photos?: (row: Row) => ReactNode }) {
    return <section className={styles.conditionReport} aria-label="Condition findings">
        <h4>Condition</h4><p>{summary}</p>
        {areas.length > 0 && <ul className={styles.scorecard}>{areas.map((row, order) => <li key={row.area} style={{ "--i": order } as CSSProperties}>
            <button type="button" className={styles.scoreRow} aria-pressed={shown === row.area} onClick={() => onShow(row)}>
                <span className={styles.areaName}>{row.area[0]!.toUpperCase() + row.area.slice(1)}</span>
                <span className={styles.meter} data-severity={row.severity} aria-label={SEVERITY_LABEL[row.severity]}><i /><i /><i /><i /></span>
                <span className={styles.severityLabel}>{SEVERITY_LABEL[row.severity]}</span>
                <span className={styles.findingNote}>{row.note}</span>
            </button>
            {photos?.(row)}
        </li>)}</ul>}
    </section>;
}
