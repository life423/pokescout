import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { fetchCardPrices, fetchCardValue, fetchConditionHistory, fetchSaleVolume, type CardPrices, type CardValue, type DailyPrice, type DailyVolume, type ValueTarget } from "../api";
import { mixedPrice, targetLabel, type CheckedSale, type ConditionSales, type SalesWindow } from "../../../shared/market-value.ts";
import { priceOn } from "../../../shared/sale-price.ts";
import { CONDITION_CODES, CONDITION_NAMES, type ConditionCode } from "../../../shared/photo-grade.ts";
import { estimateLine, evidenceText, spreadLabels, type EstimateDay } from "./pokescout-estimate.ts";
import { dollars, paceSentence, salesByType, TYPE_LINE_SALES, typeSentence } from "./sale-sentences.ts";
import styles from "./CardValue.module.css";
import { StockPhoto } from "./StockPhoto.tsx";

// One card's value, laid out by Andrew's rules for this page (test/client/check-value-rules.test.ts checks them):
// - Two estimates, each labeled with its source, never blended: sold listings first, then TCGplayer.
//   A graded card has only ours; the TCGplayer side says plainly that TCGplayer doesn't price graded cards.
// - Condition chips (Any, NM, LP, MP, HP, DMG) and graded chips with a grade menu sit together under the prices.
// - The chart has one TCGplayer line (cyan) and one eBay line (gold), both solid and unbroken, over the same stretch of
//   days, with dates along the bottom and a readout that follows the pointer. No dots, no dashes. Only real data is drawn:
//   when a card's history starts later than the range, the chart starts there and says so.
// - When the panel is given Pokescout estimates, the chart adds them as a third line: one solid, unbroken violet line in a
//   single style (Andrew, Dec 22). What backs a day is said in the tooltip only. The two source lines keep their own look. Without estimates the chart is unchanged.
// - A switch above the chart shows the market price (the default) or auctions against Buy It Now, two eBay lines (Andrew, Dec 23).
//   Every line is named at its right end with its latest price. How often the card sells is a sentence, not bars.
// - Sources come in two tabs, eBay sales and TCGplayer. No lists of left-out sales, no shares, no process notes,
//   no confidence label. Counts agree everywhere; "Estimated" shows when few sales were in the chosen condition.
// - TCGplayer's prices show at once; the eBay side fills in when its sales are read.

const money = (value: number) => value >= 1000 ? `$${Math.round(value).toLocaleString("en-US")}` : `$${value.toFixed(2)}`;
const SALE_TYPES = { auction: "Auction", fixed_price: "Buy It Now", best_offer_accepted: "Buy It Now" } as const;
const GRADERS = ["PSA", "CGC", "BGS", "SGC"] as const;
const gradesFor = (grader: string) => grader === "PSA" ? ["10", "9", "8", "7", "6", "5", "4", "3", "2", "1"]
    : ["10", "9.5", "9", "8.5", "8", "7.5", "7", "6.5", "6", "5", "4", "3", "2", "1"];
const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const percent = (share: number) => `${Math.round(share * 100)}%`;

type ChartView = "all" | "types";
export interface ValueSuggestion { label: string; target: ValueTarget }

/** One key per selection, whatever order its fields arrive in. */
const targetKey = (target: ValueTarget) => target.kind === "raw" ? `raw:${target.condition}` : `graded:${target.grader}:${Number(target.grade)}:${target.qualifier ?? ""}`;
const sameTarget = (a: ValueTarget, b: ValueTarget) => targetKey(a) === targetKey(b);
const ANY: ValueTarget = { kind: "raw", condition: "any" };
/** The grades either side of one, for "try PSA 6 or PSA 8" when a grade has too few sales. */
function nearbyGrades(target: Extract<ValueTarget, { kind: "graded" }>): ValueTarget[] {
    const grades = gradesFor(target.grader), at = grades.indexOf(target.grade);
    return [grades[at + 1], grades[at - 1]].filter((grade): grade is string => !!grade).map(grade => ({ kind: "graded", grader: target.grader, grade, qualifier: null }));
}
/** "30% LP, 25% MP, 18% NM": the condition mix TCGplayer's prices are weighted by, largest first. */
const mixText = (mix: CardValue["mix"]) => Object.entries(mix).sort((a, b) => b[1]! - a[1]!).map(([code, share]) => `${percent(share!)} ${code}`).join(", ");

/** What the panel shows of the card before its value arrives. */
export interface ValueCard { name: string; set: string; number: string; finish: keyof typeof FINISH_NAMES; firstEdition?: boolean; edition?: CardValue["printing"]["edition"]; image: string | null }

export function CardValuePanel({ catalogId, finish, expectedEdition, firstEdition = expectedEdition === "first-edition", initialTarget, suggestions = [], card, onChangePrinting, estimatesFor, showEstimates = false }: {
    catalogId: string; finish?: string; firstEdition?: boolean; initialTarget?: ValueTarget; suggestions?: ValueSuggestion[];
    card?: ValueCard; expectedEdition?: ValueCard["edition"]; onChangePrinting?: () => void;
    /** Pokescout's line stays off the chart until Andrew approves its price. The server still records its days. */
    showEstimates?: boolean;
    /** Optional local preview, used in place of the answer's own daily estimates. */
    estimatesFor?: (target: ValueTarget) => EstimateDay[] | undefined;
}) {
    // Opens on "Any condition" unless a scan or a search named one.
    const [target, setTarget] = useState<ValueTarget>(initialTarget ?? ANY);
    // Every selection's answer is kept, so going back to one is instant.
    const answers = useRef(new Map<string, CardValue>());
    const [, setVersion] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);
    const [prices, setPrices] = useState<CardPrices | null>(null);
    const [view, setView] = useState<ChartView>("all");
    useEffect(() => { if (initialTarget) setTarget(initialTarget); }, [initialTarget && targetKey(initialTarget)]);
    useEffect(() => { answers.current.clear(); setVersion(n => n + 1); setPrices(null); }, [catalogId, finish, firstEdition]);
    // TCGplayer's side first: one cached catalog read, so it shows while the eBay sales are still being read.
    useEffect(() => {
        const controller = new AbortController();
        fetchCardPrices({ catalogId, finish, firstEdition }, controller.signal).then(result => { if (!controller.signal.aborted) setPrices(result); }, () => {});
        return () => controller.abort();
    }, [catalogId, finish, firstEdition]);
    const waiting = useRef(new Set<string>());
    useEffect(() => { waiting.current.clear(); }, [catalogId, finish, firstEdition]);
    // The chosen selection, and the raw prices behind the table whatever is chosen.
    const wanted = target.kind === "raw" ? [target] : [target, ANY];
    useEffect(() => {
        setError(null);
        const controller = new AbortController();
        for (const item of wanted) {
            const key = targetKey(item);
            if (answers.current.has(key) && !waiting.current.has(key)) continue;
            fetchCardValue({ catalogId, finish, firstEdition, target: item }, controller.signal, result => {
                if (controller.signal.aborted) return;
                waiting.current.add(key);
                answers.current.set(key, result);
                setVersion(n => n + 1);
            }).then(result => {
                if (controller.signal.aborted) return;
                waiting.current.delete(key);
                answers.current.set(key, result);
                setVersion(n => n + 1);
            }, reason => {
                if (controller.signal.aborted) return;
                if (waiting.current.delete(key) && answers.current.has(key)) { setVersion(n => n + 1); return; }
                if (sameTarget(item, target)) setError(reason instanceof Error ? reason.message : "The value couldn't be loaded."); });
        }
        return () => controller.abort();
    }, [catalogId, finish, firstEdition, targetKey(target), attempt]);

    const current = answers.current.get(targetKey(target)) ?? null;
    // Any raw answer carries every condition's estimate and the condition mix.
    const rawAnswer = current?.target.kind === "raw" ? current : [...answers.current.values()].find(answer => answer.target.kind === "raw") ?? null;
    // Never carry an estimate between conditions, grades or printings while a selection changes.
    const requestedEdition = firstEdition ? "first-edition" : expectedEdition ?? card?.edition;
    const estimates = current && current.target.kind === "raw" && current.target.condition !== "any" &&
        sameTarget(current.target, target) && current.printing.catalogId === catalogId &&
        (!finish || current.printing.finish === finish) &&
        (!requestedEdition || (current.printing.edition ?? "unlimited") === requestedEdition)
        ? estimatesFor?.(current.target) ?? (showEstimates ? current.pokescoutDays : undefined) : undefined;
    const tcgplayer = prices?.tcgplayer ?? current?.tcgplayer ?? null;
    const known = current?.printing ?? prices?.printing;
    const identity: ValueCard | undefined = card ?? (known && { name: known.name, set: known.set, number: known.number, finish: known.finish, firstEdition: known.edition === "first-edition", image: known.image });
    const set = identity?.set.replace(/\s*\((?:Shadowless|Unlimited|1st Edition)\)$/i, "");
    const edition = firstEdition || identity?.firstEdition || known?.edition === "first-edition" ? "1st Edition"
        : /shadowless/i.test(identity?.set ?? "") || known?.edition === "shadowless" ? "Shadowless"
        : set === "Base Set" || identity?.edition === "unlimited" || known?.edition === "unlimited" || /^unlimited\b/i.test(known?.variant ?? "") ? "Unlimited" : "";
    const quote = current?.sold?.find(row => row.source === "justtcg");
    const quotePending = waiting.current.has(targetKey(target));
    const loading = !current && !error;
    return <section className={styles.panel} aria-label="Card value" aria-busy={loading}>
        <div className={styles.hero}>
            {identity && <div className={styles.identity}>
                <StockPhoto where="check-value" printing={{ catalogId, name: identity.name, set: identity.set, number: identity.number || null,
                    edition: requestedEdition ?? (edition === "1st Edition" ? "first-edition" : edition === "Shadowless" ? "shadowless" : "unlimited"),
                    finish: identity.finish }} sources={[identity.image]} className={styles.art} alt={`${identity.name}, ${identity.set}`} />
                <div className={styles.named}>
                    <h3>{identity.name}</h3>
                    <p>{[set, edition, identity.number, FINISH_NAMES[identity.finish]].filter(Boolean).join(" · ")}</p>
                    {onChangePrinting && <button type="button" className={styles.change} onClick={onChangePrinting}>Change printing</button>}
                </div>
            </div>}
            <Estimates edition={edition} target={target} current={current} rawAnswer={rawAnswer} tcgplayer={tcgplayer} error={error} onRetry={() => setAttempt(n => n + 1)} onPick={setTarget} />
        </div>
        {current?.sold && <div className={styles.marketActivity} aria-live="polite">
            <strong>JustTCG</strong>
            {quotePending ? <span>Loading sales…</span>
                : quote?.periods?.some(window => window.sales !== null) ? quote.periods.filter(window => window.sales !== null).map(window => <span key={window.days}>
                    {[`${window.days} days`, salesCount(window), averageText(window)].filter(Boolean).join(" · ")}
                </span>) : <span>Sales unavailable for this selection</span>}
        </div>}
        {suggestions.length > 0 && <div className={styles.chips} role="group" aria-label="From your scan">
            <span className={styles.fieldLabel}>From your scan</span>
            {suggestions.map(item => <button key={item.label} type="button" className={styles.chip} aria-pressed={sameTarget(item.target, target)} onClick={() => setTarget(item.target)}>{item.label}</button>)}
        </div>}
        <Choices target={target} onPick={setTarget} />
        {current && <TrendGraph key={targetKey(current.target)} value={current} view={view} onView={setView} mix={rawAnswer?.mix ?? null} firstEdition={firstEdition} estimates={estimates} />}
        {current && <Sources value={current} tcgplayer={tcgplayer ?? []} tcgSales={quotePending ? "loading" : quote?.conditions ?? null} />}
    </section>;
}

export const FINISH_NAMES = { holo: "Holo", "reverse-holo": "Reverse holo", "non-holo": "Non-holo" } as const;
type Finish = keyof typeof FINISH_NAMES;
/** The value for any catalog card: asks for the finish first when the card has more than one. */
export function AnyCardValue({ catalogId, finishes, finish, edition, target }: {
    catalogId: string; finishes: Finish[]; finish?: Finish; edition?: ValueCard["edition"]; target?: ValueTarget;
}) {
    const [chosen, setChosen] = useState<Finish | undefined>(finish ?? (finishes.length === 1 ? finishes[0] : undefined));
    return <div className={styles.any}>
        {finishes.length > 1 && <div className={styles.chips} role="group" aria-label="Finish">
            {finishes.map(item => <button key={item} type="button" className={styles.chip} aria-pressed={chosen === item} onClick={() => setChosen(item)}>{FINISH_NAMES[item]}</button>)}
        </div>}
        {chosen || finishes.length === 0 ? <CardValuePanel key={chosen ?? "only"} catalogId={catalogId} finish={chosen} expectedEdition={edition} initialTarget={target} />
            : <p className={styles.basis}>Choose the finish to see its value.</p>}
    </div>;
}

type Prices = CardPrices["tcgplayer"];
function SourceIcon({ source }: { source: "ebay" | "tcgplayer" }) {
    return <svg className={styles.sourceIcon} viewBox="0 0 24 24" aria-hidden="true" fill="none"
        stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
        {source === "ebay"
            ? <path d="M5 3h14v18l-3.5-2-3.5 2-3.5-2L5 21zM9 7h6m-6 5 2 2 4-4" />
            : <path d="M3 3v17h18M7 14l4-5 4 3 6-7m-5 0h5v5" />}
    </svg>;
}

// A lookup's maximum window can be months longer than the actual sale history in the saved sample.
function saleSample(value: CardValue) {
    const { salesUsed, windowDays } = value.estimate;
    const count = salesUsed.toLocaleString("en-US") + (salesUsed === 1 ? " sale" : " sales");
    if (value.salesCoverage?.complete !== false) return windowDays ? count + " · last " + windowDays + " days" : count;
    const dates = value.sales.filter(sale => sale.counted).map(sale => sale.soldOn).sort();
    const first = dates[0], last = dates.at(-1);
    if (!first || !last) return count + " · limited sample";
    const period = new Intl.DateTimeFormat("en-US", {
        month: "short", day: "numeric", year: first.slice(0, 4) === value.checkedAt.slice(0, 4) ? undefined : "numeric", timeZone: "UTC",
    }).formatRange(new Date(first), new Date(last));
    return count + " · " + period + " · limited sample";
}

function SalesLoading() {
    return <div className={styles.salesLoading} role="status">
        <span>Checking recent sales…</span>
        <span className={styles.activity} aria-hidden="true" />
    </div>;
}
function Estimates({ edition, target, current, rawAnswer, tcgplayer, error, onRetry, onPick }: {
    edition: string; target: ValueTarget; current: CardValue | null; rawAnswer: CardValue | null; tcgplayer: Prices | null; error: string | null; onRetry: () => void; onPick: (target: ValueTarget) => void;
}) {
    const label = targetLabel(target), key = targetKey(target);
    let tcg: React.ReactNode;
    if (target.kind === "graded") tcg = <p className={styles.none}>TCGplayer doesn't price graded cards.</p>;
    else if (!tcgplayer) tcg = <><div className={styles.placeholder} aria-hidden="true" /><p className={styles.basis}>Loading TCGplayer's prices…</p></>;
    else if (target.condition === "any") {
        const mixed = rawAnswer ? mixedPrice(tcgplayer, rawAnswer.mix) : null;
        const sorted = tcgplayer.map(row => row.price).sort((a, b) => a - b);
        tcg = mixed !== null ? <><p className={styles.price} key={"t" + key} data-reveal>{money(mixed)}</p>
                <p className={styles.basis} title={mixText(rawAnswer!.mix)}>Market price for the same condition mix</p></>
            : sorted.length && sorted[0] === sorted.at(-1) ? <><p className={styles.price}>{money(sorted[0]!)}</p>
                <p className={styles.basis}>Market price · {tcgplayer.length === 1 ? CONDITION_NAMES[tcgplayer[0]!.condition] : "All listed conditions"}</p></>
            : sorted.length ? <><p className={styles.price} key="t-range">{money(sorted[0]!)} – {money(sorted.at(-1)!)}</p>
                <p className={styles.basis}>Market price, Damaged to Near Mint</p></>
            : <p className={styles.none}>TCGplayer has no prices for this printing.</p>;
    } else {
        const row = tcgplayer.find(item => item.condition === target.condition);
        tcg = row ? <><p className={styles.price} key={"t" + key} data-reveal>{money(row.price)}</p><p className={styles.basis}>Market price today</p></>
            : <p className={styles.none}>TCGplayer has no {label} price for this printing.</p>;
    }
    const estimate = current?.estimate;
    const sample = current && current.estimate.price !== null ? saleSample(current) : "";
    return <div className={styles.estimates} aria-live="polite">
        <div className={styles.estimate} data-source="ebay" data-estimated={estimate?.estimated || undefined} data-in-condition={estimate?.inCondition}>
            <p className={styles.from}><SourceIcon source="ebay" />{estimate ? "eBay sales" : "Recent sales"} <span className={styles.what}>{[edition, label].filter(Boolean).join(" · ")}</span>{estimate?.estimated && <span className={styles.badge}>Estimated</span>}</p>
            {error ? <div className={styles.problem} role="alert"><p>{error}</p><button type="button" className={styles.retry} onClick={onRetry}>Try again</button></div>
                : !estimate ? <SalesLoading />
                : estimate.price === null ? <div className={styles.thin}>
                    <p className={styles.none}>Not enough {label} sales to price it</p>
                    {target.kind === "graded" && <div className={styles.chips} role="group" aria-label="Nearby grades">
                        {nearbyGrades(target).map(item => <button key={targetKey(item)} type="button" className={styles.chip} onClick={() => onPick(item)}>Try {targetLabel(item)}</button>)}
                    </div>}
                </div>
                : <><p className={styles.price} key={"e" + key + current!.checkedAt} data-reveal>{money(estimate.price)}</p>
                    <p className={styles.basis} title={current?.salesCoverage?.complete === false ? undefined : estimate.basis}>{sample}{target.kind === "raw" && target.condition !== "any" && estimate.inCondition < estimate.salesUsed ? `, ${estimate.inCondition.toLocaleString("en-US")} listed as ${target.condition}` : ""}</p></>}
        </div>
        <div className={styles.estimate} data-source="tcgplayer">
            <p className={styles.from}><SourceIcon source="tcgplayer" />TCGplayer <span className={styles.what}>{[edition, label].filter(Boolean).join(" · ")}</span></p>
            {tcg}
        </div>
    </div>;
}

/** Condition chips for a raw card, then graded chips with the grade beside the chosen company. */
function Choices({ target, onPick }: { target: ValueTarget; onPick: (target: ValueTarget) => void }) {
    const graded = target.kind === "graded" ? target : null;
    const grade = graded?.grade ?? "9";
    return <div className={styles.choices}>
        <div className={styles.chips} role="group" aria-label="Condition">
            <span className={styles.fieldLabel}>Condition</span>
            {(["any", ...CONDITION_CODES] as const).map(condition => <button key={condition} type="button" className={styles.chip}
                aria-pressed={target.kind === "raw" && target.condition === condition} aria-label={condition === "any" ? "Any condition" : CONDITION_NAMES[condition]}
                onClick={() => onPick({ kind: "raw", condition })}>{condition === "any" ? "Any" : condition}</button>)}
        </div>
        <div className={styles.chips} role="group" aria-label="Grading company">
            <span className={styles.fieldLabel}>Graded</span>
            {GRADERS.map(item => <button key={item} type="button" className={styles.chip} aria-pressed={graded?.grader === item}
                onClick={() => onPick({ kind: "graded", grader: item, grade: gradesFor(item).includes(grade) ? grade : "9", qualifier: null })}>{item}</button>)}
            {graded && <label className={styles.gradeSelect}><span className={styles.srOnly}>Grade</span>
                <select aria-label="Grade" value={graded.grade} onChange={event => onPick({ ...graded, grade: event.target.value, qualifier: null })}>
                    {gradesFor(graded.grader).map(item => <option key={item} value={item}>Grade {item}</option>)}</select></label>}
        </div>
    </div>;
}

const RANGES = [30, 90, 180, 365] as const;
/** Days of eBay sale counts read for a range: the range and enough before it that its first day already has a full median
 * window. TCGplayer's history needs only the range itself. */
const READ_DAYS: Record<typeof RANGES[number], 90 | 180 | 365> = { 30: 90, 90: 180, 180: 365, 365: 365 };
/** The selection over time, in one of two views over the same days.
 * Market price: what it sold for on eBay, TCGplayer's daily price and, when given, Pokescout's estimate. A specific condition
 * or grade uses its own matching sales; Any condition uses PKMNPrices' daily medians of raw sales in every condition.
 * Auction vs Buy It Now: two eBay lines from the same checked sales, each priced the way the value is.
 * No line breaks: a day without a price keeps the last one. */
function TrendGraph({ value, view, onView, mix, firstEdition, estimates }: { value: CardValue; view: ChartView; onView: (view: ChartView) => void; mix: CardValue["mix"] | null; firstEdition: boolean; estimates?: EstimateDay[] }) {
    // Opens on the shortest range that holds this selection's sales, so a slab that sold four months ago isn't an empty chart.
    const [range, setRange] = useState<typeof RANGES[number]>(() => fittingRange(value));
    const [volume, setVolume] = useState<DailyVolume[] | "failed" | null>(null);
    const graded = value.target.kind === "graded";
    const condition = value.target.kind === "raw" ? value.target.condition : null;
    const specific = graded || condition !== "any";
    // The TCGplayer line: the chosen condition's price, or for "any condition" the main conditions of the eBay sales' mix
    // (each at least 15% of it), weighted by their shares. Each condition's history costs credits, so the small ones are left out.
    const shares = useMemo<Partial<Record<ConditionCode, number>>>(() => condition === "any" ? mainConditions(mix ?? {}) : condition ? { [condition]: 1 } : {}, [condition, mix && JSON.stringify(mix)]);
    const [histories, setHistories] = useState<Partial<Record<ConditionCode, DailyPrice[]>> | "failed" | null>(null);
    useEffect(() => {
        const codes = Object.keys(shares) as ConditionCode[];
        if (!codes.length) { setHistories({}); return; }
        const controller = new AbortController();
        setHistories(null);
        Promise.all(codes.map(code => fetchConditionHistory(value.printing.catalogId, value.printing.finish, code, range, controller.signal, firstEdition).then(body => [code, body.days] as const)))
            .then(entries => { if (!controller.signal.aborted) setHistories(Object.fromEntries(entries)); },
                () => { if (!controller.signal.aborted) setHistories("failed"); });
        return () => controller.abort();
    }, [value.printing.catalogId, value.printing.finish, firstEdition, shares, range]);
    useEffect(() => {
        // Raw cards use PKMNPrices' own daily counts. Their graded counts mix every grade, so a slab's graph counts its own sales.
        if (specific) { setVolume(null); return; }
        const controller = new AbortController();
        setVolume(null);
        fetchSaleVolume(value.printing.catalogId, value.printing.finish, false, READ_DAYS[range], controller.signal, firstEdition)
            .then(body => { if (!controller.signal.aborted) setVolume(body.days); },
                () => { if (!controller.signal.aborted) setVolume("failed"); });
        return () => controller.abort();
    }, [value.printing.catalogId, value.printing.finish, firstEdition, specific, range]);

    const today = value.checkedAt.slice(0, 10);
    const rangeStart = isoDay(Date.parse(today) - range * DAY_MS);
    const counted = useMemo(() => value.sales.filter(sale => sale.counted), [value]);
    // Every day with sales, before the range too (for the median window).
    const allDays = useMemo(() => {
        if (!specific) return Array.isArray(volume) ? volume.filter(day => day.sales > 0) : [];
        const counts = new Map<string, number>();
        for (const sale of counted) counts.set(sale.soldOn, (counts.get(sale.soldOn) ?? 0) + 1);
        return [...counts.entries()].map(([date, sales]) => ({ date, sales, median: null })).sort((a, b) => a.date.localeCompare(b.date));
    }, [volume, specific, counted]);
    // The eBay and TCGplayer lines share a start date within the selected range, or later when the
    // history starts later. The eBay side starts on the first day with ten sales behind it (before PKMNPrices had gathered
    // that many, a day's median would rest on one or two; a slab with fewer in all starts on its first sale), and the
    // TCGplayer side on its first recorded price.
    let running = 0;
    const firstSales = allDays.find(day => (running += day.sales) >= WINDOW_SALES)?.date ?? allDays[0]?.date;
    const tcgFirst = histories && histories !== "failed" ? (Object.keys(shares) as ConditionCode[]).map(code => histories[code]?.map(day => day.date).sort()[0]).filter((day): day is string => !!day).sort().at(-1) : undefined;
    const earliest = [rangeStart, firstSales, tcgFirst].filter((day): day is string => !!day && day <= today).sort().at(-1)!;
    const fullEbay = useMemo(() => specific ? saleLine(counted, earliest, today)
        : rollingMedian(allDays.flatMap(day => day.median ? [{ date: day.date, price: day.median, count: day.sales }] : []), earliest, today).line, [specific, counted, allDays, earliest, today]);
    // While PKMNPrices was still starting to collect a card's sales, it caught only a few a day and their medians swing: the
    // source lines start on the first day whose last two weeks hold at least half the card's usual two weeks of sales (the
    // median over its last 30 days). A card that is always quiet keeps its whole history.
    const salesIn14 = (day: string) => allDays.filter(item => item.date <= day && item.date > isoDay(Date.parse(day) - 14 * DAY_MS)).reduce((sum, item) => sum + item.sales, 0);
    const recentDays = Array.from({ length: 30 }, (_, back) => isoDay(Date.parse(today) - back * DAY_MS)).map(salesIn14).sort((a, b) => a - b);
    const usual = recentDays[15] ?? 0;
    const sourceStart = usual >= WINDOW_SALES ? fullEbay.find(point => salesIn14(point.date) * 2 >= usual)?.date ?? earliest : earliest;
    const ebayLine = fullEbay.filter(point => point.date >= sourceStart);
    const tcgLine = useMemo(() => histories && histories !== "failed" ? combineHistories(histories, shares, sourceStart, today) : [], [histories, shares, sourceStart, today]);
    // A saved estimate can predate the source curves. Extend only the axis to show it.
    const pokescoutLine = useMemo(() => estimates?.length ? estimateLine(estimates, rangeStart, today) : [], [estimates, rangeStart, today]);
    // Auctions and Buy It Now: the same counted sales, split by how they sold.
    const typeLines = useMemo(() => {
        const kinds = salesByType(counted);
        const line = (sales: CheckedSale[]) => sales.length < TYPE_LINE_SALES ? [] : saleLine(sales, rangeStart, today).filter(point => point.count >= TYPE_LINE_SALES);
        return { auction: line(kinds.auction), fixed: line(kinds.fixed) };
    }, [counted, rangeStart, today]);
    // How often it sells is counted over the days the saved sales reach back, which can be far fewer than the price's window.
    const windowStart = value.estimate.windowDays ? isoDay(Date.parse(today) - value.estimate.windowDays * DAY_MS) : rangeStart;
    const oldestSaved = value.salesCoverage?.complete === false ? value.sales.map(sale => sale.soldOn).sort()[0] : undefined;
    const paceStart = oldestSaved && oldestSaved > windowStart ? oldestSaved : windowStart;
    const comparing = view === "types";
    const series: { id: "ebay" | "tcgplayer" | "pokescout" | "auction"; name: string; line: DailyPrice[]; look: string | undefined }[] = (comparing
        ? [{ id: "ebay" as const, name: "Buy It Now", line: typeLines.fixed, look: styles.ebayLine }, { id: "auction" as const, name: "Auction", line: typeLines.auction, look: styles.auctionLine }]
        : [{ id: "tcgplayer" as const, name: "TCGplayer", line: tcgLine, look: styles.line }, { id: "ebay" as const, name: "eBay sold", line: ebayLine, look: styles.ebayLine },
            { id: "pokescout" as const, name: "Pokescout", line: pokescoutLine, look: styles.pokescoutLine }]).filter(item => item.line.length);
    const start = comparing ? series.map(item => item.line[0]!.date).sort()[0] ?? rangeStart
        : pokescoutLine[0] && pokescoutLine[0].date < sourceStart ? pokescoutLine[0].date : sourceStart;
    const spanDays = Math.round((Date.parse(today) - Date.parse(start)) / DAY_MS);
    const single = !comparing && pokescoutLine.length === 1 ? pokescoutLine[0] : undefined;
    const prices = series.flatMap(item => item.line.map(point => point.price));
    const [graphRef, width] = useWidth();
    const [selectedDay, setHover] = useState<string | null>(null);
    const hover = selectedDay && selectedDay >= start && selectedDay <= today ? selectedDay : null;
    const what = targetLabel(value.target);
    const tcgName = condition === "any" ? `TCGplayer, ${Object.keys(shares).join(" + ") || "condition"} mix` : `TCGplayer ${what}`;
    const noVolume = !specific && volume === "failed";
    const sentence = comparing ? specific ? typeSentence(counted, today) : ""
        : noVolume ? "Sales volume unavailable" : specific ? paceSentence(allDays, paceStart, today, dayLabel)
        : volume ? paceSentence(allDays, isoDay(Date.parse(today) - 30 * DAY_MS), today, dayLabel) : "";
    const head = <>
        <div className={styles.views} role="group" aria-label="What the chart shows">{([["all", "Market price"], ["types", "Auction vs Buy It Now"]] as const).map(([key, name]) =>
            <button key={key} type="button" aria-pressed={view === key} onClick={() => { onView(key); setHover(null); }}>{name}</button>)}</div>
        <div className={styles.graphHead}>
            <figcaption>{comparing ? "What it sold for on eBay" : "Price over time"} · {what}</figcaption>
            <div className={styles.ranges} role="group" aria-label="Range">{RANGES.map(days => <button key={days} type="button" aria-pressed={range === days} onClick={() => { setRange(days); setHover(null); }}>{days === 365 ? "1Y" : `${days}D`}</button>)}</div>
        </div>
        <p className={styles.sentence}>{sentence}</p>
    </>;
    const waiting = !comparing && ((volume === null && !specific) || histories === null);
    if (comparing && !specific) return <figure className={styles.graph}>{head}
        <p className={styles.pickCondition}>Choose a condition or grade above to compare. With every condition mixed, a worn copy sold at auction would look like a bargain.</p></figure>;
    if (waiting || !prices.length) return <figure className={styles.graph}>{head}
        {waiting ? <div className={styles.graphWait} aria-hidden="true" /> : null}
        {!comparing && <p className={styles.graphNote}>{waiting ? "Loading the price history…"
            : histories === "failed" || volume === "failed" ? "Price history couldn’t be loaded."
            : value.sales.some(sale => sale.counted && sale.soldOn >= rangeStart) ? "Not enough price history to draw a chart."
            : `No ${graded ? what : "raw"} sales to chart in the last ${range === 365 ? "year" : `${range} days`}.`}</p>}</figure>;

    // Wide screens get a tall chart: about a third as tall as it is wide.
    const W = Math.max(280, width), H = Math.round(Math.min(400, Math.max(240, W * 0.32))), pad = { left: 56, right: 84, top: 16, bottom: 30 };
    const plotH = H - pad.top - pad.bottom, plotW = W - pad.left - pad.right;
    const x = (date: string) => pad.left + (spanDays ? (Date.parse(date) - Date.parse(start)) / (spanDays * DAY_MS) : 0.5) * plotW;
    const sorted = [...prices].sort((a, b) => a - b);
    const low = sorted[Math.floor(sorted.length * 0.02)]!, high = sorted[Math.ceil(sorted.length * 0.98) - 1]!;
    // A short history can be less than 2% of the combined series. Always include the estimate in the scale.
    const daily = comparing ? [] : pokescoutLine.map(point => point.price);
    const [yMin, yMax, ticks] = niceScale(Math.max(0, Math.min(low, ...daily) * 0.9), Math.max(high, ...daily) * 1.1 || 1);
    const y = (price: number) => pad.top + plotH - (Math.min(Math.max(price, yMin), yMax) - yMin) / (yMax - yMin) * plotH;
    const path = (piece: DailyPrice[]) => piece.map(point => `${x(point.date)},${y(point.price)}`).join(" ");
    const dates = dateTicks(start, today, plotW);

    // Following the pointer (or a finger, or the arrow keys) snaps to the nearest day and shows what that day holds.
    const dayAt = (clientX: number, box: DOMRect) => {
        const offset = Math.round(((clientX - box.left) / box.width * W - pad.left) / plotW * spanDays);
        return isoDay(Date.parse(start) + Math.min(spanDays, Math.max(0, offset)) * DAY_MS);
    };
    const follow = (event: React.PointerEvent<SVGSVGElement>) => setHover(dayAt(event.clientX, event.currentTarget.getBoundingClientRect()));
    const step = (event: React.KeyboardEvent<SVGSVGElement>) => {
        const move = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, Home: -spanDays, End: spanDays }[event.key];
        if (event.key === "Escape") { setHover(null); return; }
        if (move === undefined) return;
        event.preventDefault();
        const from = hover ?? today;
        const next = Math.min(Date.parse(today), Math.max(Date.parse(start), Date.parse(from) + move * DAY_MS));
        setHover(isoDay(next));
    };
    const on = <T extends DailyPrice>(line: T[]) => hover ? line.find(point => point.date === hover) : undefined;
    const tcgOn = on(tcgLine), ebayOn = on(ebayLine), estimateOn = on(pokescoutLine), fixedOn = on(typeLines.fixed), auctionOn = on(typeLines.auction);
    const soldOn = allDays.find(day => day.date === hover)?.sales ?? 0;
    const soldText = noVolume || (hover && hover < sourceStart) ? "Sales volume unavailable" : `${soldOn} sold ${specific ? `as ${what}` : "raw, every condition"}`;
    const behind = (point: LinePoint) => `${point.count.toLocaleString("en-US")} ${point.count === 1 ? "sale" : "sales"}${point.window ? ` over ${point.window} days` : " so far"}`;
    const reading = hover && [`${dayLabel(hover)}, ${what}`, ...comparing
        ? [fixedOn && `Buy It Now ${money(fixedOn.price)}, ${behind(fixedOn)}`, auctionOn && `Auction ${money(auctionOn.price)}, ${behind(auctionOn)}`]
        : [estimates && (estimateOn ? `Pokescout estimate ${money(estimateOn.price)}, ${evidenceText(estimateOn, dayLabel)}` : "No Pokescout estimate yet"),
            ebayOn && `eBay ${money(ebayOn.price)}, ${behind(ebayOn)}`, tcgOn && `${tcgName} ${money(tcgOn.price)}`, soldText]].filter(Boolean).join(". ");
    // A screen reader moves through the days like a slider and hears each day's reading.
    const slider = (estimates || comparing) && { role: "slider", "aria-label": `${what} prices by day, since ${dayLabel(start)}`, "aria-valuemin": 0, "aria-valuemax": spanDays,
        "aria-valuenow": Math.round((Date.parse(hover ?? today) - Date.parse(start)) / DAY_MS), "aria-valuetext": reading || "Use the arrow keys to read each day",
        onFocus: () => setHover(day => day ?? today) };
    // Every line is named at its right end with its latest price, so no line needs a key or is told apart by color alone.
    const ends = spreadLabels(series.map(({ id, name, line }) => ({ id, name, price: line.at(-1)!.price, y: y(line.at(-1)!.price) })), 34, pad.top + 8, pad.top + plotH - 8);

    return <figure className={styles.graph}>
        {head}
        <div ref={graphRef} className={styles.graphBox} style={{ minHeight: 240 }}>
            {/* Drawn only once its width is known, so it never paints at a guessed size first. */}
            {width > 0 && <svg key={view} viewBox={`0 0 ${W} ${H}`} width="100%" role="img" tabIndex={0} aria-label={`${what} prices since ${dayLabel(start)}. Use the arrow keys to read each day.`} {...slider}
                onPointerMove={follow} onPointerDown={follow} onPointerLeave={event => { if (event.pointerType === "mouse") setHover(null); }} onKeyDown={step} onBlur={() => setHover(null)}>
                {ticks.map(tick => <g key={tick}><line className={styles.grid} x1={pad.left} x2={W - pad.right} y1={y(tick)} y2={y(tick)} />
                    <text className={styles.axis} x={pad.left - 8} y={y(tick) + 4} textAnchor="end">{axisMoney(tick)}</text></g>)}
                {series.map(item => item.line.length > 1 && <polyline key={item.id} className={item.look} points={path(item.line)} />)}
                {single && <circle className={styles.pokescoutPoint} cx={x(single.date)} cy={y(single.price)} r={4} />}
                {ends.map(end => <text key={end.id} className={styles.lineName} data-line={end.id} y={end.y - 3}><tspan x={W - pad.right + 8}>{end.name}</tspan><tspan x={W - pad.right + 8} dy={15}>{dollars(end.price)}</tspan></text>)}
                {hover && <line className={styles.guide} x1={x(hover)} x2={x(hover)} y1={pad.top} y2={pad.top + plotH} />}
                {dates.map((date, index) => <text key={date} className={styles.axis} x={x(date)} y={H - 6} textAnchor={dates.length === 1 ? "middle" : index === 0 ? "start" : index === dates.length - 1 ? "end" : "middle"}>{dayLabel(date)}</text>)}
            </svg>}
            {hover && <div className={styles.tip} style={{ "--day": `${x(hover) / W * 100}%` } as React.CSSProperties} role={slider ? undefined : "status"} aria-hidden={slider ? true : undefined}
                data-side={x(hover) > pad.left + plotW / 2 ? "left" : "right"}>
                <strong>{dayLabel(hover)} · {what}</strong>
                {comparing ? <>
                    {fixedOn && <span><i className={styles.keyEbay} /><b>Buy It Now {money(fixedOn.price)}</b><small>{behind(fixedOn)}</small></span>}
                    {auctionOn && <span><i className={styles.keyAuction} /><b>Auction {money(auctionOn.price)}</b><small>{behind(auctionOn)}</small></span>}
                </> : <>
                    {estimates && (estimateOn ? <span><i className={styles.keyPokescout} /><b>Pokescout estimate {money(estimateOn.price)}</b><small>{evidenceText(estimateOn, dayLabel)}</small></span>
                        : <span><i />No Pokescout estimate yet</span>)}
                    {ebayOn && <span><i className={styles.keyEbay} />eBay {money(ebayOn.price)} <small>{behind(ebayOn)}</small></span>}
                    {tcgOn && <span><i className={styles.keyLine} />{tcgName} {money(tcgOn.price)}</span>}
                    <span><i />{soldText}</span>
                </>}
            </div>}
            <p className={styles.tipHint} data-hidden={hover ? true : undefined}>Touch the chart to read a day.</p>
        </div>
        {!comparing && estimates && (single || !pokescoutLine.length) && <p className={styles.legend}><span>{single ? <><span className={styles.keyPokescout} />Pokescout estimate · {dayLabel(single.date)} · {money(single.price)}</>
            : "No Pokescout estimate in this range"}</span></p>}
        {!comparing && histories === "failed" && <p className={styles.graphNote}>TCGplayer's price history couldn't load.</p>}
    </figure>;
}

/** The conditions holding at least 15% of a mix, with their shares. */
export function mainConditions(mix: Partial<Record<ConditionCode, number>>): Partial<Record<ConditionCode, number>> {
    return Object.fromEntries(Object.entries(mix).filter(([, share]) => (share ?? 0) >= 0.15));
}

/** Dates along the bottom, evenly spaced, about one every 90 pixels, always the first day and today. */
export function dateTicks(start: string, today: string, plotWidth: number): string[] {
    if (start >= today) return [today];
    const span = Math.round((Date.parse(today) - Date.parse(start)) / DAY_MS);
    const count = Math.max(2, Math.min(span + 1, Math.floor(plotWidth / 90) + 1));
    return [...new Set(Array.from({ length: count }, (_, index) => isoDay(Date.parse(start) + Math.round(span * index / (count - 1)) * DAY_MS)))];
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
// Each day's window is the shortest of 14, 30, 60 or 90 days that holds 10 sales, so a quiet stretch doesn't swing on one sale. Sales from before the range are read
// too, so the first day already has a full window. Where the card's history is younger than the window, the median is
// of every sale so far. A quiet stretch keeps the last median once the first sale is available.
const WINDOWS_DAYS = [14, 30, 60, 90] as const, WINDOW_SALES = 10;
/** `window` is absent when the price is worked out the way the value is, from every counted sale up to that day. */
interface LinePoint extends DailyPrice { count: number; window?: number }
const daysFrom = (start: string, today: string) => Array.from({ length: Math.max(0, Math.round((Date.parse(today) - Date.parse(start)) / DAY_MS) + 1) }, (_, day) => isoDay(Date.parse(start) + day * DAY_MS));
/** The value's own math on each day, so the line ends on the price shown above it. */
const saleLine = (sales: CheckedSale[], start: string, today: string): LinePoint[] => daysFrom(start, today).flatMap(date => {
    const price = priceOn(sales, date);
    return price ? [{ date, ...price }] : [];
});
export function rollingMedian(items: { date: string; price: number; count: number }[], start: string, today: string) {
    const recent = items.filter(item => item.date <= today && item.date >= isoDay(Date.parse(start) - 90 * DAY_MS));
    const line: LinePoint[] = [];
    for (let time = Date.parse(start); time <= Date.parse(today); time += DAY_MS) {
        const day = isoDay(time);
        const within = (days: number) => recent.filter(item => item.date >= isoDay(time - (days - 1) * DAY_MS) && item.date <= day);
        const total = (items: typeof recent) => items.reduce((sum, item) => sum + item.count, 0);
        const window = WINDOWS_DAYS.find(days => total(within(days)) >= WINDOW_SALES) ?? WINDOWS_DAYS.at(-1)!;
        const inside = within(window), count = total(inside);
        if (count) line.push({ date: day, price: weightedMedianOf(inside), count, window });
        else if (line.length) line.push({ ...line.at(-1)!, date: day, count: line.at(-1)!.count });
    }
    return { line };
}
function weightedMedianOf(items: { price: number; count: number }[]) {
    const sorted = [...items].sort((a, b) => a.price - b.price), total = sorted.reduce((sum, item) => sum + item.count, 0);
    let running = 0;
    for (const item of sorted) { running += item.count; if (running >= total / 2) return item.price; }
    return sorted.at(-1)!.price;
}
/** TCGplayer's daily price from the source start to today, conditions weighted by their shares; a missing day carries
 * the last price forward. This line never starts before a condition's first recorded price. */
export function combineHistories(histories: Partial<Record<ConditionCode, DailyPrice[]>>, shares: Partial<Record<ConditionCode, number>>, start: string, today: string): DailyPrice[] {
    const codes = (Object.keys(shares) as ConditionCode[]).filter(code => histories[code]?.length);
    if (!codes.length) return [];
    const filled = Object.fromEntries(codes.map(code => {
        const days = [...histories[code]!].sort((a, b) => a.date.localeCompare(b.date));
        const known = new Map(days.map(day => [day.date, day.price]));
        let last = [...days].reverse().find(day => day.date <= start)?.price ?? NaN;
        const out = new Map<string, number>();
        for (let time = Date.parse(start); time <= Date.parse(today); time += DAY_MS) { const day = isoDay(time); last = known.get(day) ?? last; out.set(day, last); }
        return [code, out];
    })) as Record<ConditionCode, Map<string, number>>;
    const weight = codes.reduce((sum, code) => sum + shares[code]!, 0);
    const line: DailyPrice[] = [];
    for (let time = Date.parse(start); time <= Date.parse(today); time += DAY_MS) {
        const day = isoDay(time);
        const price = codes.reduce((sum, code) => sum + filled[code].get(day)! * shares[code]!, 0) / weight;
        if (Number.isFinite(price)) line.push({ date: day, price });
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
/** The two sources, eBay sales then TCGplayer, as two tabs. */
function Sources({ value, tcgplayer, tcgSales }: { value: CardValue; tcgplayer: Prices; tcgSales: ConditionSales[] | "loading" | null }) {
    const id = useId();
    const graded = value.target.kind === "graded";
    const [tab, setTab] = useState<"tcgplayer" | "ebay">("ebay");
    const counted = value.sales.filter(sale => sale.counted);
    const what = targetLabel(value.target);
    const asOf = tcgplayer.map(row => row.asOf).filter(Boolean).sort().at(-1);
    return <section className={styles.sources} aria-label="Sources">
        <h3 className={styles.sourcesTitle}>Sources</h3>
        <div className={styles.tabs} role="tablist" aria-label="Source" onKeyDown={event => {
            if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
            event.preventDefault();
            const next = event.key === "Home" ? "ebay" : event.key === "End" ? "tcgplayer" : tab === "tcgplayer" ? "ebay" : "tcgplayer";
            setTab(next);
            event.currentTarget.querySelector<HTMLButtonElement>(`[data-source="${next}"]`)?.focus();
        }}>
            <button id={`${id}-ebay-tab`} data-source="ebay" type="button" role="tab" tabIndex={tab === "ebay" ? 0 : -1} aria-controls={`${id}-ebay-panel`} aria-selected={tab === "ebay"} onClick={() => setTab("ebay")}><SourceIcon source="ebay" />eBay sales</button>
            <button id={`${id}-tcg-tab`} data-source="tcgplayer" type="button" role="tab" tabIndex={tab === "tcgplayer" ? 0 : -1} aria-controls={`${id}-tcg-panel`} aria-selected={tab === "tcgplayer"} onClick={() => setTab("tcgplayer")}><SourceIcon source="tcgplayer" />TCGplayer</button>
        </div>
        <section id={`${id}-tcg-panel`} className={styles.source} data-source="tcgplayer" hidden={tab !== "tcgplayer"} role="tabpanel" aria-labelledby={`${id}-tcg-tab`}>
            <div className={styles.sourceHead}><h4>TCGplayer prices and sales</h4><p className={styles.sourceNote}>By condition{asOf ? ` · ${dayLabel(asOf.slice(0, 10))}` : ""} · via PKMNPrices{Array.isArray(tcgSales) && !graded ? " and JustTCG" : ""}</p></div>
            <div className={styles.sourceBody}>{graded ? <p className={styles.sourceNote}>TCGplayer doesn't price graded cards.</p> : <>
                {tcgplayer.length ? <>
                    <p className={styles.sourceNote} role="status">{tcgSales === "loading" ? "Loading sale totals…" : tcgSales ? "Market price, then sale totals. TCGplayer's individual sales aren't available." : "Sale totals aren't available for this card right now."}</p>
                    <ul className={styles.sales}>{tcgplayer.map(row => <li key={row.condition} className={`${styles.sale} ${styles.conditionRow}`} data-totals={tcgSales !== null || undefined} data-current={value.target.kind === "raw" && row.condition === value.target.condition || undefined}>
                        <span className={styles.conditionName}>{CONDITION_NAMES[row.condition]}</span>
                        <span className={styles.salePrice}>{money(row.price)}</span>
                        {tcgSales === "loading" ? [7, 30].map(days => <span key={days} className={styles.totalWait} aria-hidden="true" />)
                            : tcgSales?.find(item => item.condition === row.condition)?.windows.map(window => <SaleTotal key={window.days} window={window} />)}
                    </li>)}</ul></>
                    : <p className={styles.sourceNote}>TCGplayer has no prices for this printing.</p>}
            </>}</div>
        </section>
        <section id={`${id}-ebay-panel`} className={styles.source} data-source="ebay" hidden={tab !== "ebay"} role="tabpanel" aria-labelledby={`${id}-ebay-tab`}>
            <div className={styles.sourceHead}><h4>eBay sold listings</h4><p className={styles.sourceNote}>{what} · {counted.length.toLocaleString("en-US")} {counted.length === 1 ? "sale" : "sales"} used</p></div>
            <div className={styles.sourceBody}><p className={styles.sourceNote}>Newest first. Shipping isn't included.</p>
            {value.salesCoverage?.complete === false && <p className={styles.sourceNote}>Based on a sample of {value.salesCoverage.sampled.toLocaleString("en-US")} saved {value.salesCoverage.sampled === 1 ? "sale" : "sales"}{graded ? "" : " across all conditions"}. Older sales may be missing.</p>}
            <SaleEvidence key={targetKey(value.target)} value={value} counted={counted} />
            </div>
        </section>
    </section>;
}

const salesCount = ({ sales }: SalesWindow) => sales ? `${sales.toLocaleString("en-US")} ${sales === 1 ? "sale" : "sales"}` : "No sales";
const averageText = ({ sales, average }: SalesWindow) => average === null ? null : `${sales === 1 ? "Sold for" : "Average"} ${money(average)}`;
/** One window's sale total: "10 sales in 30 days" over the average and the range they sold for. */
function SaleTotal({ window }: { window: SalesWindow }) {
    const { days, sales, low, high } = window, average = averageText(window);
    if (sales === null) return null;
    const range = sales > 1 && low !== null && high !== null && low !== high ? `${money(low)} to ${money(high)}` : null;
    return <span className={styles.saleTitle} data-none={sales === 0 || undefined}>{salesCount(window)} in {days} days{average !== null && <small>{average}{range && <><span className={styles.totalDot}> · </span><span className={styles.totalRange}>{range}</span></>}</small>}</span>;
}

function SaleEvidence({ value, counted }: { value: CardValue; counted: CheckedSale[] }) {
    const [showAll, setShowAll] = useState(false);
    const any = new Set(value.anyConditionSaleIds);
    const others = value.sales.filter(sale => !sale.counted && any.has(sale.id));
    return <>
        {counted.length > 0 && <ul className={styles.sales}>{(showAll ? counted : counted.slice(0, FIRST_SALES)).map(sale => <Sale key={sale.id} sale={sale} />)}</ul>}
        {!showAll && counted.length > FIRST_SALES && <button type="button" className={styles.more} onClick={() => setShowAll(true)}>Show all {counted.length.toLocaleString("en-US")}</button>}
        {others.length > 0 && <details className={styles.relatedSales}>
            <summary>View {others.length} more {others.length === 1 ? "sale" : "sales"} for this printing</summary>
            <p className={styles.sourceNote}>Across all conditions, for comparison only. These sales don’t affect the {targetLabel(value.target)} price.</p>
            <ul className={styles.sales}>{others.map(sale => <Sale key={sale.id} sale={sale} />)}</ul>
        </details>}
    </>;
}

function conditionText(sale: CheckedSale) {
    if (!sale.condition) return null;
    if (sale.condition === "unknown") return "Condition unknown";
    return sale.conditionFrom === "read" ? `${CONDITION_NAMES[sale.condition]} (read from the title)` : CONDITION_NAMES[sale.condition];
}
const TYPE_ICONS = {
    auction: "m14 4 6 6M12.5 5.5l6 6M9 9l6 6M12 12l-8 8M3 21h9",
    fixed_price: "M12 3H4v8l9.5 9.5 7.5-7.5zM8 8h.01",
} as const;
function TypeTag({ type }: { type: keyof typeof SALE_TYPES }) {
    return <span className={styles.typeTag} data-auction={type === "auction" || undefined}><svg viewBox="0 0 24 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d={TYPE_ICONS[type === "auction" ? type : "fixed_price"]} /></svg>{SALE_TYPES[type]}</span>;
}
function Sale({ sale }: { sale: CheckedSale }) {
    const detail = [sale.grader && sale.grade ? `${sale.grader} ${sale.grade}` : conditionText(sale),
        sale.sellerCountry && sale.sellerCountry !== "US" && `Seller in ${sale.sellerCountry}`].filter(Boolean).join(" · ");
    return <li className={styles.sale}>
        <span className={styles.saleDate}>{dayLabel(sale.soldOn)}</span>
        <span className={styles.salePrice}>{money(sale.price)}</span>
        <span className={styles.saleTitle}>{sale.title}<small className={styles.saleDetail}>{sale.saleType && <TypeTag type={sale.saleType} />}{detail}</small></span>
        {sale.url && <a className={styles.saleLink} href={sale.url} target="_blank" rel="noreferrer noopener" aria-label={`View listing: ${sale.title}`}>View listing</a>}
    </li>;
}
