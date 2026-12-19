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

export function CardValuePanel({ catalogId, finish, firstEdition = false, initialTarget, suggestions = [], card, onChangePrinting }: {
    catalogId: string; finish?: string; firstEdition?: boolean; initialTarget?: ValueTarget; suggestions?: ValueSuggestion[];
    card?: ValueCard; onChangePrinting?: () => void;
}) {
    // Opens on "Any condition" unless a scan or a search named one: the one number taken straight from the sales, nothing adjusted.
    const [target, setTarget] = useState<ValueTarget>(initialTarget ?? { kind: "raw", condition: "any" });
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
    // TCGplayer prices raw conditions only; "any condition" shows its Near Mint price, as the chart's TCGplayer line does.
    const tcgCondition = target.kind === "raw" ? (target.condition === "any" ? "NM" : target.condition) : null;
    const tcg = tcgCondition ? current?.tcgplayer.find(row => row.condition === tcgCondition) ?? null : null;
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
            <p className={styles.eyebrow}>{label}</p>
            {error ? <div className={styles.problem} role="alert"><p>{error}</p><button type="button" className={styles.retry} onClick={() => setAttempt(n => n + 1)}>Try again</button></div>
                : loading ? <><div className={styles.placeholder} aria-hidden="true" /><p className={styles.status}>Reading {label} sales…</p></>
                : estimate && <div className={styles.estimates}>
                    {/* Two estimates, never blended: TCGplayer's price, then ours from eBay sales. Each matches its line on the chart. */}
                    {tcg && <div className={styles.estimate}>
                        <p className={styles.from}><i className={styles.keyLine} />TCGplayer{target.kind === "raw" && target.condition === "any" ? " · Near Mint" : ""}</p>
                        <p className={styles.price} key={"t" + targetKey(target) + current!.checkedAt} data-reveal>{money(tcg.price)}</p>
                        <p className={styles.basis}>{target.kind === "raw" && target.condition === "any" ? "TCGplayer prices each condition apart; this is its Near Mint market price" : "TCGplayer's market price today"}</p>
                    </div>}
                    <div className={styles.estimate}>
                        <p className={styles.from}><i className={styles.keyEbay} />eBay sales{estimate.estimated ? " · estimated" : ""}</p>
                        {estimate.price === null ? <div className={styles.thin}>
                            <p className={styles.none}>Not enough {label} sales to price it</p>
                            {target.kind === "graded" && <div className={styles.chips} role="group" aria-label="Nearby grades">
                                {nearbyGrades(target).map(item => <button key={targetKey(item)} type="button" className={styles.chip} onClick={() => setTarget(item)}>Try {targetLabel(item)}</button>)}
                            </div>}
                        </div> : <>
                            <p className={styles.price} key={"e" + targetKey(target) + current!.checkedAt} data-reveal>{money(estimate.price)}</p>
                            <p className={styles.basis}>{estimate.basis}</p>
                        </>}
                    </div>
                </div>}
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
export function AnyCardValue({ catalogId, finishes, finish, target }: { catalogId: string; finishes: Finish[]; finish?: Finish; target?: ValueTarget }) {
    const [chosen, setChosen] = useState<Finish | undefined>(finish ?? (finishes.length === 1 ? finishes[0] : undefined));
    return <div className={styles.any}>
        {finishes.length > 1 && <div className={styles.chips} role="group" aria-label="Finish">
            {finishes.map(item => <button key={item} type="button" className={styles.chip} aria-pressed={chosen === item} onClick={() => setChosen(item)}>{FINISH_NAMES[item]}</button>)}
        </div>}
        {chosen || finishes.length === 0 ? <CardValuePanel key={chosen ?? "only"} catalogId={catalogId} finish={chosen} initialTarget={target} />
            : <p className={styles.basis}>Choose the finish to see its value.</p>}
    </div>;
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
                <button type="button" className={styles.chip} title="Any condition: every raw sale, conditions mixed" aria-label="Any condition"
                    aria-pressed={target.kind === "raw" && target.condition === "any"} onClick={() => onChange({ kind: "raw", condition: "any" })}>Any</button>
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
/** The selection over time, kept simple: one solid line for what it sold for on eBay and one for TCGplayer's daily price, with
 * each day's sales as bars. A raw card's eBay line is PKMNPrices' daily median of every raw sale (the whole range, every day),
 * adjusted to the chosen condition by the same factor as the value; a slab's is the rolling median of that grade's sales.
 * Neither line breaks: a day without a price keeps the last one. No dots, no dotted lines. */
function TrendGraph({ value, firstEdition }: { value: CardValue; firstEdition: boolean }) {
    // Opens on the shortest range that holds this selection's sales, so a slab that sold four months ago isn't an empty chart.
    const [range, setRange] = useState<typeof RANGES[number]>(() => fittingRange(value));
    const [volume, setVolume] = useState<DailyVolume[] | "failed" | null>(null);
    const graded = value.target.kind === "graded";
    const condition = value.target.kind === "raw" ? value.target.condition : null;
    // TCGplayer prices each condition apart; "any condition" compares with its Near Mint price.
    const wanted: ConditionCode | null = condition === "any" ? "NM" : condition;
    const [history, setHistory] = useState<DailyPrice[] | "failed" | null>(null);
    useEffect(() => {
        if (!wanted) { setHistory([]); return; }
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
    // A slab's graph is its own grade's sales; a raw card's is PKMNPrices' daily counts and medians of every raw sale.
    const slabSales = graded ? value.sales.filter(sale => sale.counted && sale.soldOn >= rangeStart) : [];
    const dataDays = useMemo(() => {
        if (!graded) return Array.isArray(volume) ? volume.filter(day => day.date >= rangeStart && day.sales > 0) : [];
        const counts = new Map<string, number>();
        for (const sale of slabSales) counts.set(sale.soldOn, (counts.get(sale.soldOn) ?? 0) + 1);
        return [...counts.entries()].map(([date, sales]) => ({ date, sales, median: null })).sort((a, b) => a.date.localeCompare(b.date));
    }, [volume, graded, rangeStart, value]);
    // The axis starts where the data does, so a card with six weeks of history doesn't open on a blank stretch.
    const firstDay = dataDays[0]?.date;
    const start = firstDay && firstDay > rangeStart ? firstDay : rangeStart;
    const spanDays = Math.max(1, Math.round((Date.parse(today) - Date.parse(start)) / DAY_MS));
    // Both lines start where the axis does, so neither runs off its left edge.
    const points = !Array.isArray(history) ? [] : everyDay(history.filter(day => day.date >= start), today);
    const scale = value.estimate.scale ?? 1;
    const { line: ebayLine, window: ebayWindow } = rollingMedian(graded ? slabSales.map(sale => ({ date: sale.soldOn, price: sale.price, count: 1 }))
        : dataDays.flatMap(day => day.median ? [{ date: day.date, price: day.median * scale, count: day.sales }] : []), start, today);
    const prices = [...points.map(point => point.price), ...ebayLine.map(point => point.price)];
    const [graphRef, width] = useWidth();
    const [hover, setHover] = useState<string | null>(null);
    const what = targetLabel(value.target);
    const tcgWhat = wanted ? CONDITION_NAMES[wanted] : "";
    const adjusted = !graded && condition !== "any";
    const head = <div className={styles.graphHead}>
        <figcaption>Price over time</figcaption>
        <div className={styles.ranges} role="group" aria-label="Range">{RANGES.map(days => <button key={days} type="button" aria-pressed={range === days} onClick={() => { setRange(days); setHover(null); }}>{days === 365 ? "1Y" : `${days}D`}</button>)}</div>
    </div>;
    if (!prices.length) return <figure className={styles.graph}>{head}
        <p className={styles.graphNote}>{volume === null && !graded || history === null ? "Loading the price history…"
            : slabSales.length ? `Only ${slabSales.length} ${what} ${slabSales.length === 1 ? "sale" : "sales"} in the last ${range === 365 ? "year" : `${range} days`}, too few for a line. They're listed under See the sources.`
            : `No ${graded ? what : "raw"} sales to chart in the last ${range === 365 ? "year" : `${range} days`}.`}</p></figure>;

    // Wide screens get a tall chart: about a third as tall as it is wide, between 260 and 420 pixels.
    const W = Math.max(280, width || 600), H = Math.round(Math.min(420, Math.max(260, W * 0.34))), pad = { left: 56, right: 12, top: 16, bottom: 92 }, barsH = Math.round(Math.min(56, H * 0.12));
    const barsTop = H - pad.bottom + 30, plotH = H - pad.top - pad.bottom, plotW = W - pad.left - pad.right;
    const x = (date: string) => pad.left + (Date.parse(date) - Date.parse(start)) / (spanDays * DAY_MS) * plotW;
    const sorted = [...prices].sort((a, b) => a - b);
    const low = sorted[Math.floor(sorted.length * 0.02)]!, high = sorted[Math.ceil(sorted.length * 0.98) - 1]!;
    const [yMin, yMax, ticks] = niceScale(Math.max(0, low * 0.9), high * 1.1 || 1);
    const y = (price: number) => pad.top + plotH - (Math.min(Math.max(price, yMin), yMax) - yMin) / (yMax - yMin) * plotH;
    const maxCount = Math.max(1, ...dataDays.map(day => day.sales));
    const barW = Math.max(1.5, plotW / spanDays - 1);
    const path = (piece: DailyPrice[]) => piece.map(point => `${x(point.date)},${y(point.price)}`).join(" ");

    // Following the pointer (or a finger, or the arrow keys) snaps to the nearest day and shows what that day holds.
    const dayAt = (clientX: number, box: DOMRect) => {
        const offset = Math.round(((clientX - box.left) / box.width * W - pad.left) / plotW * spanDays);
        return isoDay(Date.parse(start) + Math.min(spanDays, Math.max(0, offset)) * DAY_MS);
    };
    const follow = (event: React.PointerEvent<SVGSVGElement>) => setHover(dayAt(event.clientX, event.currentTarget.getBoundingClientRect()));
    const step = (event: React.KeyboardEvent<SVGSVGElement>) => {
        const move = { ArrowLeft: -1, ArrowRight: 1, Home: -spanDays, End: spanDays }[event.key];
        if (event.key === "Escape") { setHover(null); return; }
        if (move === undefined) return;
        event.preventDefault();
        const from = hover ?? (move < 0 ? today : start);
        const next = Math.min(Date.parse(today), Math.max(Date.parse(start), Date.parse(from) + move * DAY_MS));
        setHover(isoDay(next));
    };
    const tcgOn = hover ? points.find(point => point.date === hover) : undefined;
    const ebayOn = hover ? ebayLine.find(point => point.date === hover) : undefined;
    const soldOn = hover ? dataDays.find(day => day.date === hover)?.sales ?? 0 : 0;
    const windowSales = ebayOn?.count ?? 0;
    const tipLeft = hover ? Math.min(Math.max(x(hover) / W * 100, 14), 86) : 0;

    return <figure className={styles.graph}>
        {head}
        <div ref={graphRef} className={styles.graphBox}>
            <svg viewBox={`0 0 ${W} ${H}`} width="100%" role="img" tabIndex={0} aria-label={`${what} prices since ${dayLabel(start)}. Use the arrow keys to read each day.`}
                onPointerMove={follow} onPointerDown={follow} onPointerLeave={event => { if (event.pointerType === "mouse") setHover(null); }} onKeyDown={step} onBlur={() => setHover(null)}>
                {ticks.map(tick => <g key={tick}><line className={styles.grid} x1={pad.left} x2={W - pad.right} y1={y(tick)} y2={y(tick)} />
                    <text className={styles.axis} x={pad.left - 8} y={y(tick) + 4} textAnchor="end">{axisMoney(tick)}</text></g>)}
                <line className={styles.baseline} x1={pad.left} x2={W - pad.right} y1={barsTop + barsH} y2={barsTop + barsH} />
                {dataDays.map(day => { const h = Math.max(1.5, day.sales / maxCount * barsH); return <rect key={day.date} className={styles.bar} data-on={day.date === hover || undefined} x={x(day.date) - barW / 2} y={barsTop + barsH - h} width={barW} height={h} />; })}
                {points.length > 1 && <polyline className={styles.line} points={path(points)} />}
                {ebayLine.length > 1 && <polyline className={styles.ebayLine} points={path(ebayLine)} />}
                {hover && <line className={styles.guide} x1={x(hover)} x2={x(hover)} y1={pad.top} y2={barsTop + barsH} />}
                <text className={styles.axis} x={pad.left} y={barsTop - 8}>Sold per day · most {maxCount}</text>
                <text className={styles.axis} x={pad.left} y={H - 4}>{dayLabel(start)}</text>
                <text className={styles.axis} x={W - pad.right} y={H - 4} textAnchor="end">{dayLabel(today)}</text>
            </svg>
            {hover && <div className={styles.tip} style={{ left: `${tipLeft}%` }} role="status">
                <strong>{dayLabel(hover)}</strong>
                {ebayOn && <span><i className={styles.keyEbay} />eBay {money(ebayOn.price)} <small>median of {windowSales} {graded ? what : "raw"} {windowSales === 1 ? "sale" : "sales"}, {ebayWindow} days{adjusted ? `, adjusted to ${what}` : ""}</small></span>}
                {tcgOn && <span><i className={styles.keyLine} />TCGplayer {tcgWhat} {money(tcgOn.price)}</span>}
                <span><i className={styles.keyBar} />{soldOn} sold {graded ? `as ${what}` : "raw, every condition"}</span>
            </div>}
        </div>
        <p className={styles.legend}>
            {ebayLine.length > 1 && <span><span className={styles.keyEbay} />eBay sold, {graded ? what : adjusted ? `adjusted to ${what}` : "every condition"} ({ebayWindow}-day median)</span>}
            {points.length > 0 && <span><span className={styles.keyLine} />TCGplayer {tcgWhat || what}, daily</span>}
            <span><span className={styles.keyBar} />{graded ? `${what} sales per day` : "eBay raw sales per day, every condition"}</span>
        </p>
        {Date.parse(start) - Date.parse(rangeStart) > 7 * DAY_MS && <p className={styles.graphNote}>Sales history for this {graded ? "grade" : "card"} starts {dayLabel(start)}.</p>}
        {ebayLine.length > 1 && Date.parse(ebayLine[0]!.date) - Date.parse(start) > 7 * DAY_MS && <p className={styles.graphNote}>The eBay line starts {dayLabel(ebayLine[0]!.date)}, once enough sales are in for a median.</p>}
        {graded && slabSales.length > 0 && ebayLine.length <= 1 && <p className={styles.graphNote}>Only {slabSales.length} {what} {slabSales.length === 1 ? "sale" : "sales"} in this range, too few for an eBay line. They're listed under See the sources.</p>}
        {history === "failed" && <p className={styles.graphNote}>TCGplayer's price history couldn't load.</p>}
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
function fittingRange(value: CardValue): typeof RANGES[number] {
    // Raw cards always have the whole raw market to draw: 90 days. A slab opens on the range that holds most of its sales.
    if (value.target.kind === "raw") return 90;
    const ages = value.sales.filter(sale => sale.counted).map(sale => (Date.parse(value.checkedAt.slice(0, 10)) - Date.parse(sale.soldOn)) / DAY_MS).sort((a, b) => a - b);
    const need = ages.length >= 3 ? ages[Math.floor(ages.length * 0.8)]! : ages.at(-1) ?? 0;
    return RANGES.find(days => days >= need) ?? 365;
}

// The eBay line: each day's median of the prices in the window up to it (a day's median counting by its sales).
// The window is the shortest of 14, 30, 60 or 90 days that usually holds 10 sales, so a card selling every day
// follows the market closely and one selling once a week still gets a line. A day counts once its window holds at
// least half the usual number (3 at least), so a few stray early days don't swing it. Once begun, a quiet stretch
// keeps the last median: the line never breaks.
const WINDOWS_DAYS = [14, 30, 60, 90] as const, WINDOW_SALES = 10;
interface LinePoint extends DailyPrice { count: number }
function rollingMedian(items: { date: string; price: number; count: number }[], start: string, today: string) {
    const span = Math.max(1, (Date.parse(today) - Date.parse(start)) / DAY_MS + 1);
    const rate = items.reduce((sum, item) => sum + item.count, 0) / span;
    const window = WINDOWS_DAYS.find(days => rate * days >= WINDOW_SALES) ?? WINDOWS_DAYS.at(-1)!;
    const minimum = Math.max(3, rate * window / 2);
    const line: LinePoint[] = [];
    for (let time = Date.parse(start); time <= Date.parse(today); time += DAY_MS) {
        const day = isoDay(time), since = isoDay(time - (window - 1) * DAY_MS);
        const inside = items.filter(item => item.date >= since && item.date <= day);
        const count = inside.reduce((sum, item) => sum + item.count, 0);
        if (count >= minimum) line.push({ date: day, price: weightedMedianOf(inside), count });
        else if (line.length) line.push({ ...line.at(-1)!, date: day, count });
    }
    return { line, window };
}
function weightedMedianOf(items: { price: number; count: number }[]) {
    const sorted = [...items].sort((a, b) => a.price - b.price), total = sorted.reduce((sum, item) => sum + item.count, 0);
    let running = 0;
    for (const item of sorted) { running += item.count; if (running >= total / 2) return item.price; }
    return sorted.at(-1)!.price;
}
/** One price for every day from the first known one to today, each missing day carrying the last price forward. */
function everyDay(points: readonly DailyPrice[], today: string) {
    const known = new Map(points.map(point => [point.date, point.price]));
    const first = points.map(point => point.date).sort()[0];
    const line: DailyPrice[] = [];
    if (!first) return line;
    for (let time = Date.parse(first); time <= Date.parse(today); time += DAY_MS) {
        const day = isoDay(time), price = known.get(day) ?? line.at(-1)?.price;
        if (price !== undefined) line.push({ date: day, price });
    }
    return line;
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
    const adjusted = wanted && wanted !== "any";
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
        <p className={styles.fine}>Sold prices are eBay sales, through PKMNPrices; shipping isn't included. A raw copy's condition comes from its title: the seller's own words, or our read of the title (marked "read"); a title that says nothing is "condition unknown" and still counts.{adjusted ? " Each sale is adjusted to the chosen condition by how this card's conditions sell against each other." : ""} A sale's share shows how much it counted: newer sales count more, and no sale more than a tenth.</p>
    </details>;
}

function conditionText(sale: CheckedSale) {
    if (!sale.condition) return null;
    if (sale.condition === "unknown") return "Condition unknown";
    return sale.conditionFrom === "read" ? `${sale.condition} (read)` : sale.condition;
}
function Sale({ sale }: { sale: CheckedSale }) {
    const body = <><span className={styles.saleDate}>{dayLabel(sale.soldOn)}</span>
        <span className={styles.salePrice}>{money(sale.price)}</span>
        <span className={styles.saleType}>{[conditionText(sale), sale.saleType && SALE_TYPES[sale.saleType], sale.itemId && `#${sale.itemId}`].filter(Boolean).join(" · ")}</span>
        <span className={styles.saleShare}>{sale.counted ? `${Math.round(sale.weight * 100)}%` : ""}</span>
        <span className={styles.saleTitle}>{sale.title}{sale.note ? <em> · {sale.note}</em> : null}</span></>;
    return <li className={styles.sale} data-out={!sale.counted || undefined}>
        {sale.url ? <a href={sale.url} target="_blank" rel="noreferrer noopener">{body}</a> : <div>{body}</div>}
    </li>;
}
