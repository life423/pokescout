import { useEffect, useMemo, useRef, useState } from "react";
import { fetchCardValue, fetchSaleVolume, type CardValue, type DailyVolume, type ValueTarget } from "../api";
import { DROP_LABELS, targetLabel, type CheckedSale, type DropReason } from "../../../shared/market-value.ts";
import { CONDITION_CODES, CONDITION_NAMES, type ConditionCode } from "../../../shared/photo-grade.ts";
import styles from "./CardValue.module.css";

// One card's value: one number first, then the sales and prices behind it, and a trend graph
// drawn from the sales themselves (never from the value). Opens on any card and after a scan.

const money = (value: number) => value >= 1000 ? `$${Math.round(value).toLocaleString("en-US")}` : `$${value.toFixed(2)}`;
const SALE_TYPES = { auction: "Auction", fixed_price: "Buy It Now", best_offer_accepted: "Best Offer" } as const;
const GRADERS = ["PSA", "CGC", "BGS"] as const;
const gradesFor = (grader: string) => grader === "PSA" ? ["10", "9", "8", "7", "6", "5", "4", "3", "2", "1"]
    : ["10", "9.5", "9", "8.5", "8", "7.5", "7", "6.5", "6", "5", "4", "3", "2", "1"];
const sameTarget = (a: ValueTarget, b: ValueTarget) => JSON.stringify(a) === JSON.stringify(b);
const dayLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export interface ValueSuggestion { label: string; target: ValueTarget }
/** A deal search for this printing and condition or grade, capped at our value. */
export interface CheaperSearch { printing: CardValue["printing"]; target: ValueTarget; maxPrice: number }
export type FindCheaper = (search: CheaperSearch) => void;

export function CardValuePanel({ catalogId, finish, initialTarget, scanId, suggestions = [], onFindCheaper }: {
    catalogId: string; finish?: string; initialTarget?: ValueTarget; scanId?: string; suggestions?: ValueSuggestion[]; onFindCheaper?: FindCheaper;
}) {
    const [target, setTarget] = useState<ValueTarget>(initialTarget ?? { kind: "raw", condition: "NM" });
    const [value, setValue] = useState<CardValue | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [loading, setLoading] = useState(true);
    const [revealKey, setRevealKey] = useState(0);
    useEffect(() => { if (initialTarget) setTarget(initialTarget); }, [JSON.stringify(initialTarget)]);
    useEffect(() => {
        const controller = new AbortController();
        setLoading(true); setError(null);
        fetchCardValue({ catalogId, finish, target, scanId }, controller.signal)
            .then(result => { setValue(result); setRevealKey(key => key + 1); }, reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "The value couldn't be loaded."); })
            .finally(() => { if (!controller.signal.aborted) setLoading(false); });
        return () => controller.abort();
    }, [catalogId, finish, JSON.stringify(target), scanId]);

    const estimate = value && sameTarget(value.target, target) ? value.estimate : null;
    return <section className={styles.panel} aria-label="Card value" aria-busy={loading}>
        <div className={styles.head}>
            <p className={styles.eyebrow}>Market value · {targetLabel(target)}</p>
            {loading && !estimate ? <div className={styles.placeholder} aria-hidden="true" />
                : error ? <p className={styles.error} role="alert">{error}</p>
                : estimate && <>
                    <p className={styles.price} key={revealKey} data-reveal>{estimate.price === null ? "Not enough sales" : money(estimate.price)}</p>
                    <p className={styles.basis}>{estimate.basis}</p>
                    <div className={styles.meta}>
                        {estimate.confidence !== "none" && <Confidence level={estimate.confidence} />}
                        {estimate.check && <span className={styles.check}>TCGplayer {money(estimate.check.price)}
                            {estimate.check.differencePct !== 0 && ` · ours is ${Math.abs(estimate.check.differencePct)}% ${estimate.check.differencePct < 0 ? "lower" : "higher"}`}</span>}
                    </div>
                    {onFindCheaper && estimate.price !== null && value && <button type="button" className={styles.cheaper}
                        onClick={() => onFindCheaper({ printing: value.printing, target: value.target, maxPrice: Math.round(estimate.price!) })}>
                        Find it cheaper <span>on eBay, under {money(estimate.price)}</span></button>}
                </>}
        </div>
        <TargetPicker target={target} onChange={setTarget} suggestions={suggestions} />
        {value && <TrendGraph value={value} />}
        {value && <Sources value={value} />}
    </section>;
}

const FINISH_NAMES = { holo: "Holo", "reverse-holo": "Reverse holo", "non-holo": "Non-holo" } as const;
type Finish = keyof typeof FINISH_NAMES;
/** The value for any catalog card: asks for the finish first when the card has more than one. */
export function AnyCardValue({ catalogId, finishes, finish, target, onFindCheaper }: { catalogId: string; finishes: Finish[]; finish?: Finish; target?: ValueTarget; onFindCheaper?: FindCheaper }) {
    const [chosen, setChosen] = useState<Finish | undefined>(finish ?? (finishes.length === 1 ? finishes[0] : undefined));
    return <div className={styles.any}>
        {finishes.length > 1 && <div className={styles.chips} role="group" aria-label="Finish">
            {finishes.map(item => <button key={item} type="button" className={styles.chip} aria-pressed={chosen === item} onClick={() => setChosen(item)}>{FINISH_NAMES[item]}</button>)}
        </div>}
        {chosen || finishes.length === 0 ? <CardValuePanel key={chosen ?? "only"} catalogId={catalogId} finish={chosen} initialTarget={target} onFindCheaper={onFindCheaper} />
            : <p className={styles.basis}>Choose the finish to see its value.</p>}
    </div>;
}

function Confidence({ level }: { level: "high" | "medium" | "low" }) {
    const filled = { low: 1, medium: 2, high: 3 }[level];
    return <span className={styles.confidence}><span className={styles.bars} aria-hidden="true">{[1, 2, 3].map(bar => <i key={bar} data-on={bar <= filled || undefined} />)}</span>
        {level[0]!.toUpperCase() + level.slice(1)} confidence</span>;
}

function TargetPicker({ target, onChange, suggestions }: { target: ValueTarget; onChange: (target: ValueTarget) => void; suggestions: ValueSuggestion[] }) {
    const grader = target.kind === "graded" ? target.grader : "PSA";
    const grade = target.kind === "graded" ? target.grade : "9";
    return <div className={styles.picker}>
        {suggestions.length > 0 && <div className={styles.chips} role="group" aria-label="From your scan">
            {suggestions.map(item => <button key={item.label} type="button" className={styles.chip} aria-pressed={sameTarget(item.target, target)} onClick={() => onChange(item.target)}>{item.label}</button>)}
        </div>}
        <div className={styles.chips} role="group" aria-label="Ungraded condition">
            {CONDITION_CODES.map(code => <button key={code} type="button" className={styles.chip} title={CONDITION_NAMES[code]}
                aria-pressed={target.kind === "raw" && target.condition === code} onClick={() => onChange({ kind: "raw", condition: code as ConditionCode })}>{code}</button>)}
        </div>
        <div className={styles.graded}>
            <span className={styles.fieldLabel}>Graded</span>
            <select aria-label="Grading company" value={target.kind === "graded" ? grader : ""} onChange={event => {
                const next = event.target.value as typeof GRADERS[number];
                onChange({ kind: "graded", grader: next, grade: gradesFor(next).includes(grade) ? grade : "9", qualifier: null });
            }}><option value="" disabled>Company</option>{GRADERS.map(item => <option key={item} value={item}>{item}</option>)}</select>
            <select aria-label="Grade" value={target.kind === "graded" ? grade : ""} onChange={event => onChange({ kind: "graded", grader, grade: event.target.value, qualifier: null })}>
                <option value="" disabled>Grade</option>{gradesFor(grader).map(item => <option key={item} value={item}>{item}</option>)}</select>
        </div>
    </div>;
}

const RANGES = [30, 90, 180, 365] as const;
/** Sales as dots (left-out ones grey), a 7-day median line and daily sale counts. Independent of the value's weighting and filters. */
function TrendGraph({ value }: { value: CardValue }) {
    const [range, setRange] = useState<typeof RANGES[number]>(90);
    const [volume, setVolume] = useState<DailyVolume[] | null>(null);
    const graded = value.target.kind === "graded";
    useEffect(() => {
        // Raw cards use PKMNPrices' own daily counts. Their graded counts mix every grade, so a slab's graph counts its own sales.
        if (graded) { setVolume(null); return; }
        const controller = new AbortController();
        fetchSaleVolume(value.printing.catalogId, value.printing.finish, false, range, controller.signal).then(body => setVolume(body.days), () => setVolume(null));
        return () => controller.abort();
    }, [value.printing.catalogId, value.printing.finish, graded, range]);

    const today = value.checkedAt.slice(0, 10);
    const start = new Date(Date.parse(today) - range * 86_400_000).toISOString().slice(0, 10);
    const dots = value.sales.filter(sale => sale.graph && sale.soldOn >= start);
    const days = useMemo(() => {
        if (volume && !graded) return volume.filter(day => day.date >= start);
        const counts = new Map<string, number[]>();
        for (const sale of dots) counts.set(sale.soldOn, [...counts.get(sale.soldOn) ?? [], sale.price]);
        return [...counts.entries()].map(([date, prices]) => ({ date, sales: prices.length, median: medianOf(prices) })).sort((a, b) => a.date.localeCompare(b.date));
    }, [volume, graded, start, dots.length]);
    const lines = rollingMedian(days, 7);
    const prices = [...dots.map(sale => sale.price), ...lines.flat().map(point => point.price)];
    const [graphRef, width] = useWidth();
    if (!prices.length) return null;
    const W = Math.max(280, width), H = 236, pad = { left: 48, right: 8, top: 10, bottom: 80 }, barsH = 36;
    const barsTop = H - pad.bottom + 26;
    const plotH = H - pad.top - pad.bottom;
    const x = (date: string) => pad.left + (Date.parse(date) - Date.parse(start)) / (Date.parse(today) - Date.parse(start)) * (W - pad.left - pad.right);
    const sorted = [...prices].sort((a, b) => a - b);
    const low = sorted[Math.floor(sorted.length * 0.02)]!, high = sorted[Math.ceil(sorted.length * 0.98) - 1]!;
    const [yMin, yMax, ticks] = niceScale(Math.max(0, low * 0.9), high * 1.1 || 1);
    const y = (price: number) => pad.top + plotH - (Math.min(Math.max(price, yMin), yMax) - yMin) / (yMax - yMin) * plotH;
    const maxCount = Math.max(1, ...days.map(day => day.sales));
    const barW = Math.max(1.5, (W - pad.left - pad.right) / range - 1);
    return <figure className={styles.graph}>
        <div className={styles.graphHead}>
            <figcaption>Price over time</figcaption>
            <div className={styles.ranges} role="group" aria-label="Range">{RANGES.map(days => <button key={days} type="button" aria-pressed={range === days} onClick={() => setRange(days)}>{days === 365 ? "1Y" : `${days}D`}</button>)}</div>
        </div>
        <div ref={graphRef} className={styles.graphBox}>
            <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`Sales of this card over the last ${range} days`}>
                {ticks.map(tick => <g key={tick}><line className={styles.grid} x1={pad.left} x2={W - pad.right} y1={y(tick)} y2={y(tick)} />
                    <text className={styles.axis} x={pad.left - 6} y={y(tick) + 4} textAnchor="end">{axisMoney(tick)}</text></g>)}
                {days.map(day => { const h = day.sales / maxCount * barsH; return <rect key={day.date} className={styles.bar} x={x(day.date) - barW / 2} y={barsTop + barsH - h} width={barW} height={h}><title>{`${dayLabel(day.date)}: ${day.sales} sold`}</title></rect>; })}
                {lines.map(line => line.length > 1 && <polyline key={line[0]!.date} className={styles.line} points={line.map(point => `${x(point.date)},${y(point.price)}`).join(" ")} />)}
                {dots.map(sale => <circle key={sale.id} className={sale.counted ? styles.dot : styles.dotOut} cx={x(sale.soldOn)} cy={y(sale.price)} r={sale.counted ? 3.2 : 2.6}>
                    <title>{`${dayLabel(sale.soldOn)} · ${money(sale.price)}${sale.reason ? ` · left out: ${DROP_LABELS[sale.reason]}` : ""}`}</title></circle>)}
                <text className={styles.axis} x={pad.left} y={H - 4}>{dayLabel(start)}</text>
                <text className={styles.axis} x={W - pad.right} y={H - 4} textAnchor="end">{dayLabel(today)}</text>
                <text className={styles.axis} x={pad.left} y={barsTop - 6}>Sold per day · busiest {maxCount}</text>
            </svg>
        </div>
        <p className={styles.legend}><span><span className={styles.keyDot} />Sale used</span> <span><span className={styles.keyOut} />Left out</span> <span><span className={styles.keyLine} />7-day median</span>
            <span><span className={styles.keyBar} />{graded ? "Sales we read per day" : "Raw sales per day, all conditions"}</span></p>
    </figure>;
}

function useWidth(): [React.RefObject<HTMLDivElement | null>, number] {
    const ref = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(600);
    useEffect(() => {
        if (!ref.current) return;
        const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry!.contentRect.width)));
        observer.observe(ref.current);
        return () => observer.disconnect();
    }, []);
    return [ref, width];
}
function medianOf(values: number[]) {
    const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
// The line is a 7-day median weighted by each day's sales, so a day with one odd sale barely moves it.
// A point needs 3 sales in its window, and the line breaks across gaps instead of bridging them.
function rollingMedian(days: { date: string; sales: number; median: number | null }[], window: number) {
    const lines: { date: string; price: number }[][] = [];
    let current: { date: string; price: number }[] = [];
    for (const day of days) {
        const since = new Date(Date.parse(day.date) - (window - 1) * 86_400_000).toISOString().slice(0, 10);
        const inWindow = days.filter(other => other.date >= since && other.date <= day.date && other.median !== null && other.sales > 0);
        const count = inWindow.reduce((sum, other) => sum + other.sales, 0);
        const last = current.at(-1);
        if (last && Date.parse(day.date) - Date.parse(last.date) > window * 86_400_000) { lines.push(current); current = []; }
        if (count >= 3) current.push({ date: day.date, price: weightedMedianOf(inWindow.map(other => [other.median!, other.sales])) });
    }
    if (current.length) lines.push(current);
    return lines;
}
function weightedMedianOf(pairs: [number, number][]) {
    const sorted = [...pairs].sort((a, b) => a[0] - b[0]);
    const half = sorted.reduce((sum, [, weight]) => sum + weight, 0) / 2;
    let running = 0;
    for (const [value, weight] of sorted) { running += weight; if (running >= half) return value; }
    return sorted.at(-1)![0];
}
// Round the axis ends to a tidy step, so ticks read $250, $500, $750 rather than $741.50.
function niceScale(min: number, max: number): [number, number, number[]] {
    const raw = (max - min) / 3 || 1, power = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].map(factor => factor * power).find(candidate => candidate >= raw)!;
    const low = Math.floor(min / step) * step, high = Math.ceil(max / step) * step;
    const ticks: number[] = [];
    for (let tick = low; tick <= high + step / 2; tick += step) ticks.push(Math.round(tick * 100) / 100);
    return [low, high, ticks];
}
function axisMoney(value: number) {
    if (value >= 1000) return `$${(value / 1000).toLocaleString("en-US", { maximumFractionDigits: 1 })}k`;
    return `$${value.toLocaleString("en-US", { maximumFractionDigits: value < 10 ? 2 : 0 })}`;
}

const FIRST_SALES = 8;
function Sources({ value }: { value: CardValue }) {
    const [showAll, setShowAll] = useState(false);
    const counted = value.sales.filter(sale => sale.counted);
    const left = value.sales.filter(sale => !sale.counted);
    const groups = new Map<DropReason, CheckedSale[]>();
    for (const sale of left) if (sale.reason) groups.set(sale.reason, [...groups.get(sale.reason) ?? [], sale]);
    const wanted = value.target.kind === "raw" ? value.target.condition : null;
    return <details className={styles.sources}>
        <summary>See the sources</summary>
        <section className={styles.source}>
            <h3>eBay sold <span>{counted.length} used · {left.length} left out</span></h3>
            {counted.length > 0 && <ul className={styles.sales}>{(showAll ? counted : counted.slice(0, FIRST_SALES)).map(sale => <Sale key={sale.id} sale={sale} />)}</ul>}
            {!showAll && counted.length > FIRST_SALES && <button type="button" className={styles.more} onClick={() => setShowAll(true)}>Show all {counted.length} sales used</button>}
            {[...groups.entries()].map(([reason, sales]) => <details key={reason} className={styles.leftOut}>
                <summary>{DROP_LABELS[reason]} <span>{sales.length}</span></summary>
                <ul className={styles.sales}>{sales.map(sale => <Sale key={sale.id} sale={sale} />)}</ul>
            </details>)}
        </section>
        {value.tcgplayer.length > 0 && <section className={styles.source}>
            <h3>TCGplayer market <span>by condition, today</span></h3>
            <table className={styles.table}><tbody>{value.tcgplayer.map(row => <tr key={row.condition} data-current={row.condition === wanted || undefined}>
                <th scope="row">{CONDITION_NAMES[row.condition]}</th><td>{money(row.price)}</td></tr>)}</tbody></table>
        </section>}
        {value.notes.length > 0 && <ul className={styles.notes}>{value.notes.map(note => <li key={note}>{note}</li>)}</ul>}
        <p className={styles.fine}>Sold prices from eBay through PKMNPrices; shipping isn't included. A sale's share shows how much it counted: newer sales count more.</p>
    </details>;
}

function Sale({ sale }: { sale: CheckedSale }) {
    const body = <><span className={styles.saleDate}>{dayLabel(sale.soldOn)}</span>
        <span className={styles.salePrice}>{money(sale.price)}</span>
        <span className={styles.saleType}>{sale.saleType ? SALE_TYPES[sale.saleType] : "Type unknown"}{sale.statedCondition ? ` · ${sale.statedCondition}` : ""}</span>
        <span className={styles.saleShare}>{sale.counted ? `${Math.round(sale.weight * 100)}%` : ""}</span>
        <span className={styles.saleTitle}>{sale.title}{sale.note ? <em> · {sale.note}</em> : null}</span></>;
    return <li className={styles.sale} data-out={!sale.counted || undefined}>
        {sale.url ? <a href={sale.url} target="_blank" rel="noreferrer noopener">{body}</a> : <div>{body}</div>}
    </li>;
}
