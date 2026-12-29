import { CONDITION_NAMES } from "../../../../shared/photo-grade.ts";
import type { MoverCondition } from "../../../../shared/movers/types.ts";
import { useEffect, useState } from "react";
import type { MoverDirection, MoverRow, MoversResponse } from "../../../../shared/movers/types.ts";
import { useWide } from "../../phone.ts";
import { fetchMovers, type MoversQuery } from "./api.ts";
import { sinceText, updatedText } from "./format.ts";
import { Arrow, ConditionSwitch, DIRECTION_LABELS, DirectionTabs, MoverCells, rowLabel } from "./parts.tsx";
import { loadQuery, saveQuery } from "./settings.ts";
import list from "./MoversPage.module.css";
import { useBackOnline } from "../../back-online.ts";
import styles from "./MoversPreview.module.css";

const COUNT = 50;
const LOADING_ROWS = 5;
const today = (direction: MoverDirection): MoversQuery => ({ window: "24h", direction, minPrice: 20 });
type Load = MoversResponse | "loading" | "failed";
interface Actions { onOpen: (row: MoverRow) => void; onSeeAll: () => void }

/** Check value's start screen: the day's biggest movers, up to 50 per side. A phone shows one side at a time and opens on the
 * side last looked at; a large screen has room for both. "See all" opens the Movers page on the same list. */
export function MoversPreview({ onOpen, onSeeAll }: Actions) {
    const [condition, setCondition] = useState<MoverCondition>(() => loadQuery().condition ?? "all");
    const wide = useWide();
    const [direction, setDirection] = useState(() => loadQuery().direction);
    const [generatedAt, setGeneratedAt] = useState<string | null>(null);
    const seeAll = (side: MoverDirection) => { saveQuery({ ...today(side), condition }); onSeeAll(); };
    const choose = (side: MoverDirection) => { setDirection(side); saveQuery({ ...loadQuery(), direction: side }); };
    const side = (value: MoverDirection) => <Side key={value + condition} condition={condition} direction={value} onOpen={onOpen} onSeeAll={wide ? () => seeAll(value) : undefined} onDated={setGeneratedAt} />;
    return <section className={styles.preview} aria-labelledby="movers-preview-title">
        <header className={styles.head}>
            <h3 id="movers-preview-title">Biggest movers today</h3>
            {!wide && <button type="button" className={styles.all} aria-label={`See all ${DIRECTION_LABELS[direction].toLowerCase()}`} onClick={() => seeAll(direction)}>See all</button>}
        </header>
        {/* Said before the prices: Recent cards and Check value show the Pokescout price, which differs. */}
        <p className={`${styles.note} ${styles.source}`}>{condition === "all" ? "TCGplayer prices weighted by 30-day sales" : "TCGplayer market prices, " + CONDITION_NAMES[condition]}</p>
        <ConditionSwitch value={condition} onChange={value => { setCondition(value); saveQuery({ ...loadQuery(), condition: value }); }} />
        {wide ? <div className={styles.sides}>{side("up")}{side("down")}</div>
            : <><div className={`${list.page} ${styles.tabs}`} data-direction={direction}><DirectionTabs value={direction} onChange={choose} /></div>{side(direction)}</>}
        <p className={styles.note}>English cards, $20 and up. {generatedAt && `${sinceText(generatedAt, "24h")} ${updatedText(generatedAt)}`}</p>
    </section>;
}

function Side({ condition, direction, onOpen, onSeeAll, onDated }: { condition: MoverCondition; direction: MoverDirection; onOpen: Actions["onOpen"]; onSeeAll?: () => void; onDated: (at: string | null) => void }) {
    const [result, setResult] = useState<Load>("loading");
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        setResult("loading");
        // A newly keyed list replaces the old snapshot. A retry can share a valid date with the other column.
        if (attempt === 0) onDated(null);
        // An answer without a list counts as failed: this is an extra, and must never take Check value down with it.
        fetchMovers({ ...today(direction), condition }, controller.signal).then(
            data => {
                if (controller.signal.aborted) return;
                if (!Array.isArray(data.rows)) return setResult("failed");
                setResult(data);
                onDated(data.generatedAt ?? null);
            },
            () => { if (!controller.signal.aborted) setResult("failed"); });
        return () => controller.abort();
    }, [direction, attempt, onDated, condition]);
    useBackOnline(result === "failed", () => setAttempt(n => n + 1));
    const rows = typeof result === "object" ? result.rows.slice(0, COUNT) : [];
    const label = DIRECTION_LABELS[direction];
    return <div className={`${list.page} ${styles.side}`} data-direction={direction}>
        {onSeeAll && <div className={styles.head}><h4><Arrow direction={direction} />{label}</h4>
            <button type="button" className={styles.all} aria-label={`See all ${label.toLowerCase()}`} onClick={onSeeAll}>See all</button></div>}
        {typeof result === "object" && result.archivedSubset && <p className={styles.note}>Limited to previously ranked printings.</p>}
        {result === "loading" ? <div className={styles.loading} role="status" aria-label={`Loading ${label.toLowerCase()}`}>{Array.from({ length: LOADING_ROWS }, (_, index) => <span key={index} />)}</div>
            : result === "failed" ? <div key="error" className={styles.message} role="alert"><p>Movers didn't load. Check your connection.</p><button type="button" className={styles.again} onClick={() => setAttempt(count => count + 1)}>Try again</button></div>
            : result.conditionUnavailable ? <p className={styles.message}>No saved comparison for this condition. Try another condition.</p>
            : !rows.length ? <p className={styles.message}>{result.status === "pending" ? "The first list appears after the next daily price update."
                : result.archivedSubset ? "No qualifying movers in the saved subset." : `No card ${direction === "up" ? "rose" : "fell"} enough today to make the list.`}</p>
            : <div className={list.ranked}><ol className={list.list} aria-label={`Today's ${label.toLowerCase()}`}>
                {rows.map((row, index) => <li key={row.tcgplayerId + row.printing}>
                    <button type="button" className={list.row} aria-label={`${rowLabel(row, index + 1)}. Check its value`} onClick={() => onOpen(row)}>
                        <MoverCells row={row} place={index + 1} direction={direction} window="24h" />
                    </button>
                </li>)}
            </ol></div>}
    </div>;
}
