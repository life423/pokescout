import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import type { MoverDirection, MoverRow, MoverWindow } from "../../../../shared/movers/types.ts";
import { cardName, detailText, dollars, money, percent, updatedText, WINDOW_LABELS } from "./format.ts";
import { Thumb } from "./Thumb.tsx";
import styles from "./CardDetails.module.css";

const WINDOWS: MoverWindow[] = ["24h", "7d", "30d"];
const WINDOW_DAYS: Record<MoverWindow, number> = { "24h": 1, "7d": 7, "30d": 30 };
const RANK_WORDS: Record<MoverWindow, string> = { "24h": "today", "7d": "this week", "30d": "this month" };
const SHORT_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const dayText = (day: string) => SHORT_DAY.format(new Date(day + "T12:00:00Z"));
function addDays(day: string, count: number): string {
    const date = new Date(day + "T12:00:00Z");
    date.setUTCDate(date.getUTCDate() + count);
    return date.toISOString().slice(0, 10);
}
/** The snapshot's own day, in Chicago time like the daily scan. */
const CENTRAL_DAY = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago", year: "numeric", month: "2-digit", day: "2-digit" });

/** The card's change over one window: the saved per-window moves, else the list's own figure. */
export function moveFor(row: MoverRow, window: MoverWindow, listWindow: MoverWindow): number | undefined {
    return row.moves?.[window] ?? (window === listWindow ? row.changePct : undefined);
}

function Arrow({ up, size = 12 }: { up: boolean; size?: number }) {
    return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 12 12"><path d={up ? "M6 2l5 8H1z" : "M6 10L1 2h10z"} fill="currentColor" /></svg>;
}
function Icon({ path, size = 20 }: { path: string; size?: number }) {
    return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d={path} /></svg>;
}

/** Round gridline steps: 1, 2 or 5 times a power of ten. */
function niceStep(span: number, lines: number): number {
    const raw = span / lines;
    const power = 10 ** Math.floor(Math.log10(raw || 1));
    return ([1, 2, 5, 10].find(m => m * power >= raw) ?? 10) * power;
}

/** The 30-day price line. Known days are joined; the last `shade` days are shaded. */
function PriceChart({ history, shade, up }: { history: NonNullable<MoverRow["history"]>; shade: number; up: boolean }) {
    const points = history.prices.map((price, i) => price === null ? null : { i, price }).filter((p): p is { i: number; price: number } => p !== null);
    if (points.length < 2) return null;
    const last = history.prices.length - 1;
    const values = points.map(p => p.price);
    const lo = Math.min(...values), hi = Math.max(...values);
    const step = niceStep(Math.max(hi - lo, hi * 0.02, 0.5), 3);
    const floor = Math.floor(lo / step) * step, ceil = Math.max(Math.ceil(hi / step) * step, floor + step);
    const W = 600, H = 200;
    const x = (i: number) => i / last * W;
    const y = (price: number) => H - (price - floor) / (ceil - floor) * H;
    const line = points.map(p => `${x(p.i).toFixed(1)},${y(p.price).toFixed(1)}`).join(" ");
    const area = `${x(points[0]!.i).toFixed(1)},${H} ${line} ${x(points.at(-1)!.i).toFixed(1)},${H}`;
    const grid: number[] = [];
    for (let v = floor; v <= ceil + step / 2; v += step) grid.push(Math.round(v * 100) / 100);
    const today = points.at(-1)!;
    const first = points[0]!;
    const dates = [0, 10, 20, last].map(i => ({ i, text: i === last ? "Today" : dayText(addDays(history.start, i)) }));
    const summary = `Near Mint price from ${money(first.price)} on ${dayText(addDays(history.start, first.i))} to ${money(today.price)} today; low ${money(lo)}, high ${money(hi)}.`;
    const shadeFrom = x(Math.max(0, last - shade));
    return <figure className={styles.chart} data-up={up}>
        <div className={styles.plot}>
            <div className={styles.yLabels} aria-hidden="true">
                {grid.map(v => <span key={v} style={{ top: `${(y(v) / H) * 100}%` }}>{money(v).replace(/\.00$/, "")}</span>)}
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={summary}>
                <rect className={styles.shade} x={shadeFrom} y={0} width={W - shadeFrom} height={H} />
                {grid.map(v => <line key={v} className={styles.gridLine} x1={0} x2={W} y1={y(v)} y2={y(v)} vectorEffect="non-scaling-stroke" />)}
                <polygon className={styles.area} points={area} />
                <polyline className={styles.line} points={line} vectorEffect="non-scaling-stroke" />
            </svg>
            <span className={styles.dot} aria-hidden="true" style={{ left: `${(x(today.i) / W) * 100}%`, top: `${(y(today.price) / H) * 100}%` }} />
        </div>
        <div className={styles.dates} aria-hidden="true">{dates.map(d => <span key={d.i}>{d.text}</span>)}</div>
    </figure>;
}

export function CardDetails({ rows, index, direction, listWindow, generatedAt, onStep, onClose, onCheckValue, onFind }: {
    rows: MoverRow[];
    index: number;
    direction: MoverDirection;
    listWindow: MoverWindow;
    generatedAt: string | null;
    onStep: (index: number) => void;
    onClose: () => void;
    onCheckValue: (row: MoverRow) => void;
    onFind?: (row: MoverRow) => void;
}) {
    const row = rows[index]!;
    const dialog = useRef<HTMLDialogElement>(null);
    // A window picked here belongs to this card; the next card starts on the list's window.
    const cardId = row.tcgplayerId + "|" + row.printing;
    const [picked, setPicked] = useState<{ card: string; window: MoverWindow } | null>(null);
    const window = picked?.card === cardId ? picked.window : listWindow;
    const setWindow = (value: MoverWindow) => setPicked({ card: cardId, window: value });
    const [drag, setDrag] = useState(0);
    const dragStart = useRef<number | null>(null);

    useEffect(() => {
        const element = dialog.current;
        if (element && !element.open) element.showModal();
    }, []);

    const step = (by: number) => { const next = index + by; if (next >= 0 && next < rows.length) onStep(next); };
    const available = WINDOWS.filter(w => moveFor(row, w, listWindow) !== undefined);
    const pct = moveFor(row, window, listWindow) ?? row.changePct;
    const up = pct >= 0;
    const previous = Math.round(row.price / (1 + pct / 100) * 100) / 100;
    const day = generatedAt ? CENTRAL_DAY.format(new Date(generatedAt)) : null;
    const listWord = direction === "up" ? "rising" : "falling";
    const history = row.history && day ? row.history : undefined;
    const stats = [
        row.range30 && { label: "30-day low", value: money(row.range30.low) },
        row.range30 && { label: "30-day high", value: money(row.range30.high) },
        row.range30 && { label: "30-day average", value: money(row.range30.avg) },
        { label: "Sales, 7 days", value: String(row.sales7d) },
        { label: "Sales, 30 days", value: String(row.sales30d) },
        row.moves?.["24h"] !== undefined && { label: "24-hour change", value: percent(row.moves["24h"]), up: row.moves["24h"] >= 0 },
    ].filter((s): s is { label: string; value: string; up?: boolean } => Boolean(s));

    // Phones: drag the sheet's top down to close it.
    const dragDown = (event: ReactPointerEvent) => { if (event.pointerType !== "mouse") dragStart.current = event.clientY; };
    const dragMove = (event: ReactPointerEvent) => { if (dragStart.current !== null) setDrag(Math.max(0, event.clientY - dragStart.current)); };
    const dragEnd = () => { if (dragStart.current === null) return; dragStart.current = null; if (drag > 90) onClose(); setDrag(0); };

    return <dialog ref={dialog} className={styles.panel} data-direction={direction} aria-labelledby="mover-details-name"
        style={drag ? { transform: `translateY(${drag}px)` } : undefined}
        onCancel={event => { event.preventDefault(); onClose(); }}
        onClick={event => { if (event.target === dialog.current) onClose(); }}
        onKeyDown={event => {
            if ((event.target as HTMLElement).closest("[data-keys=own]")) return;
            if (event.key === "ArrowRight") { event.preventDefault(); step(1); }
            if (event.key === "ArrowLeft") { event.preventDefault(); step(-1); }
        }}>
        <div className={styles.sheet}>
            <div className={styles.top} onPointerDown={dragDown} onPointerMove={dragMove} onPointerUp={dragEnd} onPointerCancel={dragEnd}>
                <span className={styles.handle} aria-hidden="true" />
                <span className={styles.rankChip}><Arrow up={direction === "up"} size={10} />No. {index + 1} {listWord} {RANK_WORDS[listWindow]}</span>
                <div className={styles.stepper}>
                    <button type="button" aria-label="Previous card" disabled={index === 0} onClick={() => step(-1)}><Icon path="m15 6-6 6 6 6" /></button>
                    <span aria-live="polite">{index + 1} of {rows.length}</span>
                    <button type="button" aria-label="Next card" disabled={index === rows.length - 1} onClick={() => step(1)}><Icon path="m9 6 6 6-6 6" /></button>
                </div>
                <button type="button" className={styles.close} aria-label="Close" onClick={onClose}><Icon path="M6 6l12 12M18 6 6 18" /></button>
            </div>

            <div className={styles.body}>
                <div className={styles.hero}>
                    <Thumb key={row.imageUrl} className={styles.picture} src={row.imageUrl} />
                    <div className={styles.facts}>
                        <h2 id="mover-details-name">{cardName(row)}</h2>
                        <p className={styles.detail}>{detailText(row)}</p>
                        <p className={styles.condition}>Near Mint · English</p>
                        <p className={styles.price}>{money(row.price)}</p>
                        <p className={styles.move} data-up={up}>
                            <strong><Arrow up={up} size={11} />{percent(pct)}</strong>
                            <strong>{dollars(row.price - previous)}</strong>
                            <span>in {WINDOW_LABELS[window]}</span>
                        </p>
                        {day && <p className={styles.was}>was {money(previous)} on {dayText(addDays(day, -WINDOW_DAYS[window]))}</p>}
                    </div>
                </div>

                {available.length > 1 && <div className={styles.segment} role="group" aria-label="Change over">
                    {available.map(w => <button key={w} type="button" aria-pressed={window === w} onClick={() => setWindow(w)}>{WINDOW_LABELS[w]}</button>)}
                </div>}

                {history && history.prices.filter(p => p !== null).length >= 2 && <section className={styles.chartCard} aria-label="Price chart">
                    <header><h3>Near Mint price, last 30 days</h3><span>Shaded: last {WINDOW_LABELS[window]}</span></header>
                    <PriceChart history={history} shade={WINDOW_DAYS[window]} up={up} />
                </section>}

                <dl className={styles.stats} data-count={stats.length}>
                    {stats.map(stat => <div key={stat.label}><dt>{stat.label}</dt><dd data-up={stat.up}>{stat.value}</dd></div>)}
                </dl>

                <div className={styles.actions}>
                    <button type="button" className={styles.primary} onClick={() => onCheckValue(row)}>Check full value</button>
                    {onFind && <button type="button" className={styles.secondary} onClick={() => onFind(row)}>Find a copy to buy</button>}
                </div>

                <p className={styles.footer}>TCGplayer market price for Near Mint English copies. Sales are Near Mint sales TCGplayer recorded.{generatedAt && ` ${updatedText(generatedAt)}`}</p>
            </div>
        </div>
    </dialog>;
}
