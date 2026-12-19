import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { fetchCardValue, fetchConditionHistory, fetchSaleVolume, type CardValue, type DailyPrice, type DailyVolume, type ValueTarget } from "../api";
import { DROP_LABELS, targetLabel, type CheckedSale, type DropReason } from "../../../shared/market-value.ts";
import { CONDITION_CODES, CONDITION_NAMES, type ConditionCode } from "../../../shared/photo-grade.ts";
import styles from "./CardValue.module.css";

// One card's value: the card beside its number, the condition or grade right by it, then a trend graph
// drawn from the sales and prices themselves (never from the value) and the sources.
// Opens on any card and after a scan or a typed search.

const money = (value: number) => value >= 1000 ? `$${Math.round(value).toLocaleString("en-US")}` : `$${value.toFixed(2)}`;
const SALE_TYPES = { auction: "Auction", fixed_price: "Buy It Now", best_offer_accepted: "Best Offer" } as const;
const GRADERS = ["PSA", "CGC", "BGS", "SGC"] as const;
const gradesFor = (grader: string) => grader === "PSA" ? ["10", "9", "8", "7", "6", "5", "4", "3", "2", "1"]
    : ["10", "9.5", "9", "8.5", "8", "7.5", "7", "6.5", "6", "5", "4", "3", "2", "1"];
const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });

export interface ValueSuggestion { label: string; target: ValueTarget }
/** A deal search for this printing and condition or grade, capped at our value. */
export interface CheaperSearch { printing: CardValue["printing"]; target: ValueTarget; maxPrice: number }
export type FindCheaper = (search: CheaperSearch) => void;

/** One key per selection, whatever order its fields arrive in. */
const targetKey = (target: ValueTarget) => target.kind === "raw" ? `raw:${target.condition}` : `graded:${target.grader}:${Number(target.grade)}:${target.qualifier ?? ""}`;
const sameTarget = (a: ValueTarget, b: ValueTarget) => targetKey(a) === targetKey(b);
/** The grades either side of one, for "try PSA 6 or PSA 8" when a grade has too few sales. */
function nearbyGrades(target: Extract<ValueTarget, { kind: "graded" }>): ValueTarget[] {
    const grades = gradesFor(target.grader), at = grades.indexOf(target.grade);
    return [grades[at + 1], grades[at - 1]].filter((grade): grade is string => !!grade).map(grade => ({ kind: "graded", grader: target.grader, grade, qualifier: null }));
}

/** What the panel shows of the card before its value arrives. */
export interface ValueCard { name: string; set: string; number: string; finish: keyof typeof FINISH_NAMES; firstEdition?: boolean; image: string | null }

export function CardValuePanel({ catalogId, finish, firstEdition = false, initialTarget, suggestions = [], card, onChangePrinting, onFindCheaper }: {
    catalogId: string; finish?: string; firstEdition?: boolean; initialTarget?: ValueTarget; suggestions?: ValueSuggestion[];
    card?: ValueCard; onChangePrinting?: () => void; onFindCheaper?: FindCheaper;
}) {
    const [target, setTarget] = useState<ValueTarget>(initialTarget ?? { kind: "raw", condition: "NM" });
    // Every selection's answer is kept, so going back to one is instant.
    const answers = useRef(new Map<string, CardValue>());
    const [shown, setShown] = useState<CardValue | null>(null);
    const [error, setError] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);
    useEffect(() => { if (initialTarget) setTarget(initialTarget); }, [initialTarget && targetKey(initialTarget)]);
    useEffect(() => { answers.current.clear(); setShown(null); }, [catalogId, finish, firstEdition]);
    useEffect(() => {
        const key = targetKey(target), known = answers.current.get(key);
        setError(null);
        if (known) { setShown(known); return; }
        const controller = new AbortController();
        fetchCardValue({ catalogId, finish, firstEdition, target }, controller.signal).then(result => {
            answers.current.set(key, result);
            setShown(result);
        }, reason => { if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "The value couldn't be loaded."); });
        return () => controller.abort();
    }, [catalogId, finish, firstEdition, targetKey(target), attempt]);

    const current = shown && sameTarget(shown.target, target) ? shown : null;
    const loading = !current && !error;
    const estimate = current?.estimate ?? null;
    const label = targetLabel(target);
    const known = shown?.printing;
    const identity: ValueCard | undefined = card ?? (known && { name: known.name, set: known.set, number: known.number, finish: known.finish, firstEdition: known.edition === "first-edition", image: known.image });
    return <section className={styles.panel} aria-label="Card value" aria-busy={loading}>
        <div className={styles.hero}>
        {identity && <div className={styles.identity}>
            <h3>{identity.name}</h3>
            <p>{identity.set} · {identity.number} · {FINISH_NAMES[identity.finish]}{identity.firstEdition ? " · 1st Edition" : ""}</p>
            {onChangePrinting && <button type="button" className={styles.change} onClick={onChangePrinting}>Change printing</button>}
        </div>}
        <TargetPicker target={target} onChange={setTarget} suggestions={suggestions} />
        <div className={styles.head} aria-live="polite">
            <p className={styles.eyebrow}>Market value · {label}</p>
            {error ? <div className={styles.problem} role="alert"><p>{error}</p><button type="button" className={styles.retry} onClick={() => setAttempt(n => n + 1)}>Try again</button></div>
                : loading ? <><div className={styles.placeholder} aria-hidden="true" /><p className={styles.status}>Reading {label} sales…</p></>
                : estimate && estimate.price === null ? <div className={styles.thin}>
                    <p className={styles.none}>Not enough {label} sales to price it</p>
                    {target.kind === "graded" && <div className={styles.chips} role="group" aria-label="Nearby grades">
                        {nearbyGrades(target).map(item => <button key={targetKey(item)} type="button" className={styles.chip} onClick={() => setTarget(item)}>Try {targetLabel(item)}</button>)}
                    </div>}
                </div>
                : estimate && <>
                    <p className={styles.priceLine}><span className={styles.price} key={targetKey(target) + current!.checkedAt} data-reveal>{money(estimate.price!)}</span></p>
                    <p className={styles.basis}>{estimate.basis}</p>
                    <div className={styles.meta}>
                        {estimate.confidence !== "none" && <Confidence level={estimate.confidence} />}
                        {estimate.check && <span className={styles.check}>TCGplayer {money(estimate.check.price)}
                            {estimate.check.differencePct !== 0 && ` · ours is ${Math.abs(estimate.check.differencePct)}% ${estimate.check.differencePct < 0 ? "lower" : "higher"}`}</span>}
                    </div>
                    {onFindCheaper && <button type="button" className={styles.cheaper}
                        onClick={() => onFindCheaper({ printing: current!.printing, target: current!.target, maxPrice: Math.round(estimate.price!) })}>
                        Find it cheaper <span>under {money(estimate.price!)}</span></button>}
                </>}
        </div>
        </div>
        {current && <div className={styles.detail}>
            <TrendGraph key={targetKey(current.target)} value={current} firstEdition={firstEdition} />
            <Sources value={current} />
        </div>}
    </section>;
}

export const FINISH_NAMES = { holo: "Holo", "reverse-holo": "Reverse holo", "non-holo": "Non-holo" } as const;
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
    const graded = target.kind === "graded" ? target : null;
    const grade = graded?.grade ?? "9";
    return <div className={styles.picker}>
        {suggestions.length > 0 && <div className={styles.row}>
            <span className={styles.fieldLabel}>From your scan</span>
            <div className={styles.chips} role="group" aria-label="From your scan">
                {suggestions.map(item => <button key={item.label} type="button" className={styles.chip} aria-pressed={sameTarget(item.target, target)} onClick={() => onChange(item.target)}>{item.label}</button>)}
            </div>
        </div>}
        <div className={styles.row}>
            <span className={styles.fieldLabel}>Raw condition</span>
            <div className={styles.chips} role="group" aria-label="Raw condition">
                {CONDITION_CODES.map(code => <button key={code} type="button" className={styles.chip} title={CONDITION_NAMES[code]} aria-label={CONDITION_NAMES[code]}
                    aria-pressed={target.kind === "raw" && target.condition === code} onClick={() => onChange({ kind: "raw", condition: code as ConditionCode })}>{code}</button>)}
            </div>
        </div>
        <div className={styles.row}>
            <span className={styles.fieldLabel}>Graded card</span>
            <div className={styles.chips} role="group" aria-label="Grading company">
                {GRADERS.map(item => <button key={item} type="button" className={styles.chip} aria-pressed={graded?.grader === item}
                    onClick={() => onChange({ kind: "graded", grader: item, grade: gradesFor(item).includes(grade) ? grade : "9", qualifier: null })}>{item}</button>)}
                {graded && <label className={styles.gradeSelect}><span className={styles.srOnly}>Grade</span>
                    <select aria-label="Grade" value={graded.grade} onChange={event => onChange({ ...graded, grade: event.target.value, qualifier: null })}>
                        {gradesFor(graded.grader).map(item => <option key={item} value={item}>{graded.grader} {item}</option>)}</select></label>}
            </div>
        </div>
    </div>;
}

const RANGES = [30, 90, 180, 365] as const;
/** The selection over time: dots for its eBay sales, a line (a slab's 7-day median, or for a raw card TCGplayer's
 * daily price for that same condition), daily counts and our value dashed. Never drawn from the value's weighting. */
function TrendGraph({ value, firstEdition }: { value: CardValue; firstEdition: boolean }) {
    // Opens on the shortest range that holds this selection's sales, so a slab that sold four months ago isn't an empty chart.
    const [range, setRange] = useState<typeof RANGES[number]>(() => fittingRange(value));
    const [volume, setVolume] = useState<DailyVolume[] | "failed" | null>(null);
    const graded = value.target.kind === "graded";
    const wanted = value.target.kind === "raw" ? value.target.condition : null;
    // PKMNPrices doesn't split eBay sales by condition, so a raw card's line is TCGplayer's price for this
    // condition: the same condition as the value, never the whole raw market.
    const [history, setHistory] = useState<DailyPrice[] | "failed" | null>(null);
    useEffect(() => {
        if (!wanted) { setHistory(null); return; }
        const controller = new AbortController();
        setHistory(null);
        fetchConditionHistory(value.printing.catalogId, value.printing.finish, wanted, range, controller.signal, firstEdition).then(body => setHistory(body.days), () => { if (!controller.signal.aborted) setHistory("failed"); });
        return () => controller.abort();
    }, [value.printing.catalogId, value.printing.finish, firstEdition, wanted, range]);
    useEffect(() => {
        // Raw cards use PKMNPrices' own daily counts. Their graded counts mix every grade, so a slab's graph counts its own sales.
        if (graded) { setVolume(null); return; }
        const controller = new AbortController();
        fetchSaleVolume(value.printing.catalogId, value.printing.finish, false, range, controller.signal, firstEdition).then(body => setVolume(body.days), () => { if (!controller.signal.aborted) setVolume("failed"); });
        return () => controller.abort();
    }, [value.printing.catalogId, value.printing.finish, firstEdition, graded, range]);

    const today = value.checkedAt.slice(0, 10);
    const rangeStart = isoDay(Date.parse(today) - range * DAY_MS);
    // Dots are sales of this exact condition or grade. A raw card's bars are every raw sale a day, drawn quietly as context.
    const ownSales = value.sales.filter(sale => sale.graph && sale.soldOn >= rangeStart && (!wanted || sale.statedCondition === wanted));
    const dataDays = useMemo(() => {
        if (!graded) return Array.isArray(volume) ? volume.filter(day => day.date >= rangeStart && day.sales > 0) : [];
        const counts = new Map<string, number[]>();
        for (const sale of ownSales) counts.set(sale.soldOn, [...counts.get(sale.soldOn) ?? [], sale.price]);
        return [...counts.entries()].map(([date, prices]) => ({ date, sales: prices.length, median: medianOf(prices) })).sort((a, b) => a.date.localeCompare(b.date));
    }, [volume, graded, rangeStart, value]);
    // The axis starts where the data does, so a card with six weeks of history doesn't open on a blank stretch.
    const firstDay = [dataDays[0]?.date, ...ownSales.map(sale => sale.soldOn)].filter((day): day is string => !!day).sort()[0];
    const start = firstDay && firstDay > rangeStart ? firstDay : rangeStart;
    const spanDays = Math.max(1, (Date.parse(today) - Date.parse(start)) / DAY_MS);
    // Sales that all landed in the last few days would pile up at the right edge: list them instead.
    const oldest = ownSales.reduce((first, sale) => sale.soldOn < first ? sale.soldOn : first, today);
    const dots = (Date.parse(today) - Date.parse(oldest)) / DAY_MS >= spanDays * 0.15 ? ownSales : [];
    const recentOnly = ownSales.length > 0 && !dots.length;
    const points = graded ? medianPoints(dataDays, 7) : Array.isArray(history) ? history.filter(day => day.date >= rangeStart) : [];
    const ours = value.estimate.price;
    const prices = [...dots.map(sale => sale.price), ...points.map(point => point.price)];
    const [graphRef, width] = useWidth();
    const what = wanted ? CONDITION_NAMES[wanted] : targetLabel(value.target);
    const head = <div className={styles.graphHead}>
        <figcaption>Price over time</figcaption>
        <div className={styles.ranges} role="group" aria-label="Range">{RANGES.map(days => <button key={days} type="button" aria-pressed={range === days} onClick={() => setRange(days)}>{days === 365 ? "1Y" : `${days}D`}</button>)}</div>
    </div>;
    if (!prices.length) return <figure className={styles.graph}>{head}
        <p className={styles.graphNote}>{!graded && (volume === null || history === null) ? "Loading the price history…" : !graded && volume === "failed" && !ownSales.length ? "The sales history couldn't load. Try another range."
            : `No ${graded ? what : "raw"} sales to chart in the last ${range === 365 ? "year" : `${range} days`}.`}</p></figure>;

    // Wide screens get a tall chart: about a third as tall as it is wide, between 260 and 420 pixels.
    const W = Math.max(280, width || 600), H = Math.round(Math.min(420, Math.max(260, W * 0.34))), pad = { left: 56, right: 12, top: 16, bottom: 92 }, barsH = Math.round(Math.min(56, H * 0.12));
    const barsTop = H - pad.bottom + 30, plotH = H - pad.top - pad.bottom;
    const x = (date: string) => pad.left + (Date.parse(date) - Date.parse(start)) / (spanDays * DAY_MS) * (W - pad.left - pad.right);
    const sorted = [...prices].sort((a, b) => a - b);
    const low = sorted[Math.floor(sorted.length * 0.02)]!, high = sorted[Math.ceil(sorted.length * 0.98) - 1]!;
    const [yMin, yMax, ticks] = niceScale(Math.max(0, Math.min(low, ours ?? low) * 0.9), Math.max(high, ours ?? high) * 1.1 || 1);
    const y = (price: number) => pad.top + plotH - (Math.min(Math.max(price, yMin), yMax) - yMin) / (yMax - yMin) * plotH;
    const maxCount = Math.max(1, ...dataDays.map(day => day.sales));
    const barW = Math.max(1.5, (W - pad.left - pad.right) / spanDays - 1);
    // Solid where the line has data; a quiet stretch (for a slab, no 7-day window with 5 sales) is bridged with dots, not left as a hole.
    const segments: { solid: boolean; points: typeof points }[] = [];
    for (const point of points) {
        const last = segments.at(-1), previous = last?.points.at(-1);
        if (previous && (Date.parse(point.date) - Date.parse(previous.date)) / DAY_MS > (graded ? 2 : 4)) segments.push({ solid: false, points: [previous, point] }, { solid: true, points: [point] });
        else if (last?.solid) last.points.push(point);
        else segments.push({ solid: true, points: [point] });
    }
    const hasBridge = segments.some(segment => !segment.solid);
    return <figure className={styles.graph}>
        {head}
        <div ref={graphRef} className={styles.graphBox}>
            <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" aria-label={`${what} sales of this card since ${dayLabel(start)}`}>
                {ticks.map(tick => <g key={tick}><line className={styles.grid} x1={pad.left} x2={W - pad.right} y1={y(tick)} y2={y(tick)} />
                    <text className={styles.axis} x={pad.left - 8} y={y(tick) + 4} textAnchor="end">{axisMoney(tick)}</text></g>)}
                <line className={styles.baseline} x1={pad.left} x2={W - pad.right} y1={barsTop + barsH} y2={barsTop + barsH} />
                {dataDays.map(day => { const h = Math.max(1.5, day.sales / maxCount * barsH); return <rect key={day.date} className={styles.bar} x={x(day.date) - barW / 2} y={barsTop + barsH - h} width={barW} height={h}><title>{`${dayLabel(day.date)}: ${day.sales} sold`}</title></rect>; })}
                {segments.map((segment, index) => segment.points.length > 1 && <polyline key={index} className={segment.solid ? styles.line : styles.bridge}
                    points={segment.points.map(point => `${x(point.date)},${y(point.price)}`).join(" ")} />)}
                {ours !== null && <g className={styles.ours}>
                    <line x1={pad.left} x2={W - pad.right} y1={y(ours)} y2={y(ours)} />
                    <text x={pad.left + 6} y={y(ours) - 7}>Our value {money(ours)}</text>
                </g>}
                {dots.map(sale => <circle key={sale.id} className={sale.counted ? styles.dot : styles.dotOut} cx={x(sale.soldOn)} cy={y(sale.price)} r={sale.counted ? 3.4 : 2.8}>
                    <title>{`${dayLabel(sale.soldOn)} · ${money(sale.price)}${sale.reason ? ` · left out: ${DROP_LABELS[sale.reason]}` : ""}`}</title></circle>)}
                <text className={styles.axis} x={pad.left} y={barsTop - 8}>Sold per day · most {maxCount}</text>
                <text className={styles.axis} x={pad.left} y={H - 4}>{dayLabel(start)}</text>
                <text className={styles.axis} x={W - pad.right} y={H - 4} textAnchor="end">{dayLabel(today)}</text>
            </svg>
        </div>
        <p className={styles.legend}>
            {ours !== null && <span><span className={styles.keyOurs} />Our value</span>}
            {dots.length > 0 && <><span><span className={styles.keyDot} />{what} sale</span><span><span className={styles.keyOut} />Left out</span></>}
            {points.length > 0 && (graded ? <span><span className={styles.keyLine} />7-day median of these sales</span> : <span><span className={styles.keyLine} />TCGplayer {what}, daily</span>)}
            {hasBridge && <span><span className={styles.keyBridge} />{graded ? "Too few sales to chart" : "No TCGplayer price those days"}</span>}
            <span><span className={styles.keyBar} />{graded ? `${what} sales per day` : "eBay raw sales per day, every condition"}</span>
        </p>
        {Date.parse(start) - Date.parse(rangeStart) > 7 * DAY_MS && <p className={styles.graphNote}>Sales history for this {graded ? "grade" : "card"} starts {dayLabel(start)}.</p>}
        {recentOnly && <p className={styles.graphNote}>All {ownSales.length} {what} {ownSales.length === 1 ? "sale" : "sales"} we read came in the last few days; they're listed under See the sources.</p>}
        {!graded && !ownSales.length && <p className={styles.graphNote}>No recent eBay sale we read says {what} in its title, so the chart shows TCGplayer's {what} price.</p>}
        {!graded && history === "failed" && <p className={styles.graphNote}>TCGplayer's price history couldn't load.</p>}
    </figure>;
}

/** The box's width, measured whenever the box appears (the graph mounts it only once there is data). */
function useWidth(): [(element: HTMLDivElement | null) => void, number] {
    const [width, setWidth] = useState(0);
    const observer = useRef<ResizeObserver | null>(null);
    const ref = useCallback((element: HTMLDivElement | null) => {
        observer.current?.disconnect();
        observer.current = null;
        if (!element) return;
        setWidth(Math.round(element.getBoundingClientRect().width));
        observer.current = new ResizeObserver(([entry]) => setWidth(Math.round(entry!.contentRect.width)));
        observer.current.observe(element);
    }, []);
    useEffect(() => () => observer.current?.disconnect(), []);
    return [ref, width];
}
function medianOf(values: number[]) {
    const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
function fittingRange(value: CardValue): typeof RANGES[number] {
    const wanted = value.target.kind === "raw" ? value.target.condition : null;
    const ages = value.sales.filter(sale => sale.graph && (!wanted || sale.statedCondition === wanted)).map(sale => (Date.parse(value.checkedAt.slice(0, 10)) - Date.parse(sale.soldOn)) / DAY_MS).sort((a, b) => a - b);
    // Raw cards always have the whole raw market to draw, so 90 days unless their own sales need longer.
    const need = ages.length >= 3 ? ages[Math.floor(ages.length * 0.8)]! : ages.at(-1) ?? 0;
    return RANGES.find(days => days >= need && (wanted ? days >= 90 : true)) ?? 365;
}

// The line is a 7-day median weighted by each day's sales, so a day with one odd sale barely moves it.
// A day gets a point only when its window holds 5 sales.
function medianPoints(days: { date: string; sales: number; median: number | null }[], window: number) {
    return days.flatMap(day => {
        const since = isoDay(Date.parse(day.date) - (window - 1) * DAY_MS);
        const inWindow = days.filter(other => other.date >= since && other.date <= day.date && other.median !== null && other.sales > 0);
        const count = inWindow.reduce((sum, other) => sum + other.sales, 0);
        return count >= 5 ? [{ date: day.date, price: weightedMedianOf(inWindow.map(other => [other.median!, other.sales])) }] : [];
    });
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
        <span className={styles.saleType}>{[sale.statedCondition, sale.saleType && SALE_TYPES[sale.saleType]].filter(Boolean).join(" · ")}</span>
        <span className={styles.saleShare}>{sale.counted ? `${Math.round(sale.weight * 100)}%` : ""}</span>
        <span className={styles.saleTitle}>{sale.title}{sale.note ? <em> · {sale.note}</em> : null}</span></>;
    return <li className={styles.sale} data-out={!sale.counted || undefined}>
        {sale.url ? <a href={sale.url} target="_blank" rel="noreferrer noopener">{body}</a> : <div>{body}</div>}
    </li>;
}
