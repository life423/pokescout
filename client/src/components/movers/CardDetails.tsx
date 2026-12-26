import { useState, type KeyboardEvent, type PointerEvent } from "react";
import type { MoverRow, MoverWindow } from "../../../../shared/movers/types.ts";
import { centralDay } from "../../central-day.ts";
import { cardName, dollars, money, percent, WINDOW_LABELS } from "./format.ts";
import { VALUE_ICON } from "../../page-icons.tsx";
import { Thumb } from "./Thumb.tsx";
import styles from "./CardDetails.module.css";

const WINDOWS: MoverWindow[] = ["24h", "7d", "30d"];
const WINDOW_DAYS: Record<MoverWindow, number> = { "24h": 1, "7d": 7, "30d": 30 };
const SHORT_DAY = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const dayText = (day: string) => SHORT_DAY.format(new Date(day + "T12:00:00Z"));
function addDays(day: string, count: number): string {
    const date = new Date(day + "T12:00:00Z");
    date.setUTCDate(date.getUTCDate() + count);
    return date.toISOString().slice(0, 10);
}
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

/** The 30-day price line. Known days are joined; the last `shade` days are shaded. A touch, the mouse or the arrow keys read a day. */
function PriceChart({ history, shade, up }: { history: NonNullable<MoverRow["history"]>; shade: number; up: boolean }) {
    const points = history.prices.map((price, i) => price === null ? null : { i, price }).filter((p): p is { i: number; price: number } => p !== null);
    const [read, setRead] = useState<number | null>(null);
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
    // A day without a price reads as the nearest one that has it.
    const follow = (event: PointerEvent<SVGSVGElement>) => {
        const box = event.currentTarget.getBoundingClientRect(), day = (event.clientX - box.left) / box.width * last;
        setRead(points.reduce((best, p) => Math.abs(p.i - day) < Math.abs(best.i - day) ? p : best).i);
    };
    const shown = points.find(p => p.i === read) ?? today;
    const move = (event: KeyboardEvent<SVGSVGElement>) => {
        const at = points.indexOf(shown), to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: points.length - 1 }[event.key];
        if (to === undefined) return;
        event.preventDefault();
        setRead(points[Math.min(points.length - 1, Math.max(0, to))]!.i);
    };
    return <figure className={styles.chart} data-up={up}>
        <p className={styles.reading} aria-live="polite"><strong>{money(shown.price)}</strong> {shown.i === last ? "today" : `on ${dayText(addDays(history.start, shown.i))}`}</p>
        <div className={styles.plot}>
            <div className={styles.yLabels} aria-hidden="true">
                {grid.map(v => <span key={v} style={{ top: `${(y(v) / H) * 100}%` }}>{money(v).replace(/\.00$/, "")}</span>)}
            </div>
            <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" tabIndex={0} aria-label={summary + " Use the arrow keys to read each day."}
                onPointerMove={follow} onPointerDown={follow} onPointerLeave={event => { if (event.pointerType === "mouse") setRead(null); }} onKeyDown={move} onBlur={() => setRead(null)}>
                <rect className={styles.shade} x={shadeFrom} y={0} width={W - shadeFrom} height={H} />
                {grid.map(v => <line key={v} className={styles.gridLine} x1={0} x2={W} y1={y(v)} y2={y(v)} vectorEffect="non-scaling-stroke" />)}
                <polygon className={styles.area} points={area} />
                {shown !== today && <line className={styles.guide} x1={x(shown.i)} x2={x(shown.i)} y1={0} y2={H} vectorEffect="non-scaling-stroke" />}
                <polyline className={styles.line} points={line} vectorEffect="non-scaling-stroke" />
            </svg>
            <span className={styles.dot} aria-hidden="true" style={{ left: `${(x(shown.i) / W) * 100}%`, top: `${(y(shown.price) / H) * 100}%` }} />
        </div>
        <div className={styles.dates} aria-hidden="true">{dates.map(d => <span key={d.i}>{d.text}</span>)}</div>
    </figure>;
}

/**
 * A mover's details, opened inside the list under its row: picture, the change over 24 hours,
 * 7 days or 30 days, a 30-day price chart, the figures the snapshot has, and two small actions.
 * Nothing here calls a provider; only the two actions leave the page.
 */
export function CardDetails({ row, listWindow, generatedAt, id, onClose, onCheckValue, onBuy }: {
    row: MoverRow;
    listWindow: MoverWindow;
    generatedAt: string | null;
    /** The region's id, for the row's aria-controls. */
    id: string;
    onClose: () => void;
    onCheckValue: (row: MoverRow) => void;
    onBuy?: (row: MoverRow) => void;
}) {
    const [window, setWindow] = useState<MoverWindow>(listWindow);
    const available = WINDOWS.filter(w => moveFor(row, w, listWindow) !== undefined);
    const pct = moveFor(row, window, listWindow) ?? row.changePct;
    const up = pct >= 0;
    const previous = Math.round(row.price / (1 + pct / 100) * 100) / 100;
    const day = generatedAt ? centralDay(generatedAt) : null;
    const history = row.history && day && row.history.prices.filter(p => p !== null).length >= 2 ? row.history : undefined;
    const stats = [
        row.range30 && { label: "30-day low", value: money(row.range30.low) },
        row.range30 && { label: "30-day high", value: money(row.range30.high) },
        row.range30 && { label: "30-day average", value: money(row.range30.avg) },
        !row.weekLow && { label: "Sales, 7 days", value: String(row.sales7d) },
        { label: "Sales, 30 days", value: String(row.sales30d) },
        row.moves?.["24h"] !== undefined && { label: "24-hour change", value: percent(row.moves["24h"]), up: row.moves["24h"] >= 0 },
    ].filter((s): s is { label: string; value: string; up?: boolean } => Boolean(s));

    return <div className={styles.expand} id={id} role="region" aria-label={`${cardName(row)} details`}>
        <div className={styles.inner}>
            <button type="button" className={styles.close} aria-label="Close details" onClick={onClose}><Icon path="m6 15 6-6 6 6" size={18} /></button>
            <div className={styles.pictureCol}>
                <Thumb className={styles.picture} row={row} large />
                <p className={styles.hint}>Tap the row again to close</p>
            </div>

            <div className={styles.facts}>
                <p className={styles.move} data-up={up}>
                    <strong><Arrow up={up} size={11} />{percent(pct)}</strong>
                    <strong>{dollars(row.price - previous)}</strong>
                    <span>in {WINDOW_LABELS[window]}</span>
                </p>
                {day && <p className={styles.was}>was {money(previous)} on {dayText(addDays(day, -WINDOW_DAYS[window]))}</p>}
                <p className={styles.sales}>{row.weekLow ? `${row.sales30d} sale${row.sales30d === 1 ? "" : "s"}` : `${row.sales7d} sale${row.sales7d === 1 ? "" : "s"} this week · ${row.sales30d}`} in 30 days</p>
                <dl className={styles.stats} data-count={stats.length}>
                    {stats.map(stat => <div key={stat.label}><dt>{stat.label}</dt><dd data-up={stat.up}>{stat.value}</dd></div>)}
                </dl>
            </div>

            <div className={styles.actions}>
                {onBuy && <button type="button" className={styles.deals} onClick={() => onBuy(row)}><Icon path="M11 17.5a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13z m5-1.5 4.5 4.5" size={18} />Find deals now<Icon path="m9 6 6 6-6 6" size={16} /></button>}
                <button type="button" onClick={() => onCheckValue(row)}><Icon path={VALUE_ICON} size={18} />Check value<Icon path="m9 6 6 6-6 6" size={14} /></button>
            </div>

            {(history || available.length > 1) && <div className={styles.chartCol}>
                {available.length > 1 && <div className={styles.segment} role="group" aria-label="Change over">
                    {available.map(w => <button key={w} type="button" aria-pressed={window === w} onClick={() => setWindow(w)}>{WINDOW_LABELS[w]}</button>)}
                </div>}
                {history && <section className={styles.chartCard} aria-label="Price chart">
                    <header><h3>Near Mint price, last 30 days</h3><span>Shaded: last {WINDOW_LABELS[window]}</span></header>
                    <PriceChart history={history} shade={WINDOW_DAYS[window]} up={up} />
                </section>}
            </div>}
        </div>
    </div>;
}
