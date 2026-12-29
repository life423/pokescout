import { useCallback, useEffect, useLayoutEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { fetchCardPrices, fetchCardValue, fetchConditionHistory, fetchSaleVolume, type CardPrices, type CardValue, type DailyPrice, type DailyVolume, type ValueTarget } from "../../api";
import { mixedPrice, targetLabel, type CheckedSale, type ConditionSales, type SalesWindow, wrongPrices } from "../../../../shared/market-value.ts";
import { centralDay } from "../../central-day.ts";
import { pickSales, priceLine, salesToPrice } from "../../../../shared/sale-price.ts";
import { CONDITION_CODES, CONDITION_NAMES, type ConditionCode } from "../../../../shared/photo-grade.ts";
import { valueChartPrice, ESTIMATED_BELOW, KIND_SALES, salesBehind, salesByType } from "../../../../shared/pokescout-price.ts";
import { endOn, basisText, nearbyText, pokescoutLine, spreadLabels } from "./pokescout-estimate.ts";
import { rollingMedian, WINDOW_SALES, type LinePoint } from "./sale-line.ts";
import { axisMoney, dollars, paceSentence, saleSample, dotSentence, typeSentence } from "./sale-sentences.ts";
import { KIND_NAMES, placeDots, type SaleKind } from "./sale-dots.ts";
import { PriceChanges } from "./PriceChanges.tsx";
import { priceChanges } from "./price-change.ts";
import styles from "./CardValue.module.css";
import { EmptyPhoto } from "../common/EmptyPhoto.tsx";
import { StockPhoto } from "../common/StockPhoto.tsx";
import { StoreOffer } from "../shop/StoreOffer.tsx";
import { useBack } from "../../back.ts";
import { usePhone } from "../../phone.ts";
import { SmartSentence, SmartWord } from "../common/SmartSentence.tsx";
import { SearchChoices } from "../find/SearchChoices.tsx";
import { useCardPeek } from "../find/card-peek.ts";
import { editionLabels, initialSearch, type SearchInput } from "../find/search-fields.ts";
import type { PhotoEdition } from "../../../../shared/catalog-photo.ts";
import type { RawConditionFilter } from "../../../../shared/card-search.ts";

// One card's value, laid out by Andrew's rules for this page:
// - Pokescout's own price leads, in violet: what a copy sells for with Buy It Now, and what it goes for at auction beside it
//   (shared/pokescout-price.ts). Any uses the observed condition mix. Mint says there is no price yet: it
//   may only come from sold copies whose photos we graded Mint.
// - Below it two smaller prices, each labeled with its source: sold listings first, then TCGplayer.
//   A graded card has only ours; the TCGplayer side says plainly that TCGplayer doesn't price graded cards.
// - Condition chips (Any, NM, LP, MP, HP, DMG) and graded chips with a grade menu sit together under the prices.
// - The chart has one TCGplayer line (cyan) and one eBay line (gold), both solid and unbroken, over the same stretch of
//   days, with dates along the bottom and a readout that follows the pointer. No dots, no dashes. Only real data is drawn:
//   raw price lines carry the first available level back to the beginning of the range.
// - Our price is the chart's third line: one solid, unbroken violet line in a single style (Andrew, Dec 22). What backs a
//   day is said in the tooltip only.
// - One choice, All (the default), Buy It Now or Auction, sets the chart and the eBay list together (Andrew, Dec 25: "Market price"
//   and "Auction vs Buy It Now" were confusing). Choosing a kind draws both kinds, so they can be compared (Andrew, Dec 23), its own on top.
//   Every line is named at its right end with its latest price. How often the card sells is a sentence, not bars.
// - Sources come in two tabs, eBay sales and TCGplayer. No lists of left-out sales, no shares, no process notes,
//   no confidence label. The eBay list shows the sales that set the price, then every other real sale of the card (Andrew,
//   Dec 25: a much longer list), as every sale, or Buy It Now or auctions alone, with how many each has. Counts agree everywhere; "Estimated" shows when few sales were in the chosen condition.
// - A phone puts them in the order people ask (Andrew, Dec 25): the right card, its price in my condition, which way the price is
//   going, what copies sold for. So one sentence says it, "A Near Mint Unlimited copy sells for $30.84", and its lit words are
//   the controls, as in the search box (Andrew, Dec 25). The chart comes next, then our price and the two source prices. Scrolled
//   past, the sentence stays at the top in few words. One line above a phone's chart names its lines with their prices, today's or the touched day's, so the lines get the
//   width their end labels take on a larger screen and no reading covers what follows. JustTCG's totals are in the TCGplayer tab.
// - How much TCGplayer's price moved over 7, 30 and 90 days, and a year once the chart has it, stands with the chart (Andrew, Dec 26: any
//   card's price change, not only the Movers lists'). It uses the prices the chart loads anyway. A slab has none.
// - TCGplayer's prices show at once; the eBay side fills in when its sales are read.

const chartMoney = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format;
const money = (value: number) => value >= 1000 ? `$${Math.round(value).toLocaleString("en-US")}` : `$${value.toFixed(2)}`;
const SALE_TYPES = { auction: "Auction", fixed_price: "Buy It Now", best_offer_accepted: "Buy It Now" } as const;
const GRADERS = ["PSA", "CGC", "BGS", "SGC"] as const;
const gradesFor = (grader: string) => grader === "PSA" ? ["10", "9", "8", "7", "6", "5", "4", "3", "2", "1"]
    : ["10", "9.5", "9", "8.5", "8", "7.5", "7", "6.5", "6", "5", "4", "3", "2", "1"];
const DAY_MS = 86_400_000;
const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);
const dayLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", day: "numeric" });
const monthLabel = (date: string) => new Date(`${date}T12:00:00`).toLocaleDateString("en-US", { month: "short", year: "numeric" });
const percent = (share: number) => `${Math.round(share * 100)}%`;

type SaleFilter = "all" | SaleKind;
/** The one choice of sales, offered at the chart and at the eBay list. */
const SALE_FILTERS = [["all", "All"], ["fixed", KIND_NAMES.fixed], ["auction", KIND_NAMES.auction]] as const;
export interface ValueSuggestion { label: string; target: ValueTarget }

/** One key per selection, whatever order its fields arrive in. */
const targetKey = (target: ValueTarget) => target.kind === "raw" ? `raw:${target.condition}` : `graded:${target.grader}:${Number(target.grade)}:${target.qualifier ?? ""}`;
const sameTarget = (a: ValueTarget, b: ValueTarget) => targetKey(a) === targetKey(b);
const ANY: ValueTarget = { kind: "raw", condition: "any" };
export const NEAR_MINT: ValueTarget = { kind: "raw", condition: "NM" };
/** The grades either side of one, for "try PSA 6 or PSA 8" when a grade has too few sales. */
function nearbyGrades(target: Extract<ValueTarget, { kind: "graded" }>): ValueTarget[] {
    const grades = gradesFor(target.grader), at = grades.indexOf(target.grade);
    return [grades[at + 1], grades[at - 1]].filter((grade): grade is string => !!grade).map(grade => ({ kind: "graded", grader: target.grader, grade, qualifier: null }));
}
/** "30% LP, 25% MP, 18% NM": the condition mix TCGplayer's prices are weighted by, largest first. */
const mixText = (mix: CardValue["mix"]) => Object.entries(mix).sort((a, b) => b[1]! - a[1]!).map(([code, share]) => `${percent(share!)} ${code}`).join(", ");

/** What the panel shows of the card before its value arrives. */
export interface ValueCard { name: string; set: string; number: string; finish: keyof typeof FINISH_NAMES; firstEdition?: boolean; edition?: CardValue["printing"]["edition"]; image: string | null;
    /** Its picture is still on its way, or was waited for and there is none. */
    photo?: "waiting" | "none" }

export function CardValuePanel({ scanned, scanPhoto, catalogId, finish, expectedEdition, firstEdition = expectedEdition === "first-edition", initialTarget, suggestions = [], card, onChangePrinting, editions, onTarget, remember = false, foldSales = false, salesLater = false }: {
    scanned?: boolean; scanPhoto?: string;
    catalogId: string; finish?: string; firstEdition?: boolean; initialTarget?: ValueTarget; suggestions?: ValueSuggestion[];
    card?: ValueCard; expectedEdition?: ValueCard["edition"]; onChangePrinting?: () => void;
    /** On a phone, the edition as a word of the sentence. `guessed`: a photo picked it. */
    editions?: { value: PhotoEdition; choices: PhotoEdition[]; guessed: boolean; onPick: (edition: PhotoEdition) => void };
    onTarget?: (target: ValueTarget) => void;
    /** The person looked this card up themselves, so it joins their history. */
    remember?: boolean;
    /** Keeps the sales behind one button, where the page goes on below. */
    foldSales?: boolean;
    /** Opens on TCGplayer's price and its changes. The eBay sales, the costly part, wait for a press unless they are already saved. */
    salesLater?: boolean;
}) {
    const phone = usePhone();
    const [salesOpen, setSalesOpen] = useState(!foldSales);
    const salesId = useId();
    // Opens on "Any condition" unless a scan or a search named one.
    const [target, setTarget] = useState<ValueTarget>(initialTarget ?? ANY);
    const [salesAsked, setSalesAsked] = useState(!salesLater);
    // Mint has no price of its own yet. Choosing it reads Near Mint, the closest price there is.
    const [mint, setMint] = useState(false);
    // While another condition loads, both columns keep the height they had, so the page doesn't shrink and scroll itself away
    // from the buttons just used.
    const priceColumn = useRef<HTMLDivElement>(null), chartColumn = useRef<HTMLDivElement>(null);
    const graph = useRef<HTMLDivElement>(null), frame = useRef<HTMLElement>(null);
    const [held, setHeld] = useState({ price: 0, chart: 0, graph: 0 });
    const hold = () => setHeld({ price: priceColumn.current?.offsetHeight ?? 0, chart: chartColumn.current?.offsetHeight ?? 0, graph: graph.current?.offsetHeight ?? 0 });
    // The word of a phone's sentence whose choices are open.
    const [word, setWord] = useState<"condition" | "edition" | null>(null);
    const closeWord = useCallback(() => setWord(null), []);
    // The one condition their history keeps: the one looked up or, after a scan that names none, the first one chosen.
    // Looking at the others afterwards doesn't change what was saved.
    const kept = useRef<ValueTarget | null>(initialTarget ?? null);
    const choose = (next: ValueTarget, { asMint = false, more = false } = {}) => {
        hold();
        if (!more) setWord(null);
        onTarget?.(next);
        setAtChart(false);
        if (!sameTarget(next, ANY)) kept.current ??= next;
        // TCGplayer has no price for a slab, and a mix of conditions is the sales' own: both need them.
        if (next.kind === "graded" || next.condition === "any") setSalesAsked(true);
        setMint(asMint);
        setTarget(next);
    };
    const pick = (next: ValueTarget) => choose(next);
    // The in-store offer, opened from the Pokescout price. It stays open through a change of condition.
    const [inStore, setInStore] = useState(false);
    const closeStore = useCallback(() => setInStore(false), []);
    // Every selection's answer is kept, so going back to one is instant.
    const answers = useRef(new Map<string, CardValue>());
    const [, setVersion] = useState(0);
    const [error, setError] = useState<string | null>(null);
    const [attempt, setAttempt] = useState(0);
    const [prices, setPrices] = useState<CardPrices | null>(null);
    // Which sales the chart and the eBay list show. Kept through a change of condition.
    const [saleFilter, setSaleFilter] = useState<SaleFilter>("all");
    // "See on the chart" leaves the sales list, so the phone's Back returns to it.
    const [atChart, setAtChart] = useState(false);
    const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth";
    const chartButton = () => chartColumn.current?.querySelector<HTMLButtonElement>("[data-to-chart]");
    useBack(atChart, () => {
        setAtChart(false);
        const button = chartButton();
        button?.focus({ preventScroll: true });
        button?.scrollIntoView({ block: "center", behavior: calm() });
    }, chartColumn);
    // Scrolling back to the list by hand is a return too, so Back is free to leave the page again.
    useEffect(() => {
        const button = atChart && chartButton();
        if (!button) return;
        let left = false;
        const watch = new IntersectionObserver(([entry]) => { if (!entry!.isIntersecting) left = true; else if (left) setAtChart(false); });
        watch.observe(button);
        return () => watch.disconnect();
    }, [atChart]);
    const showChart = () => {
        setAtChart(true);
        const container = graph.current;
        if (!container) return;
        // The chart may still be loading or waiting for a condition.
        const target = container.querySelector<SVGSVGElement>("svg[tabindex]") ?? container;
        target.focus({ preventScroll: true });
        (container.querySelector("figure") ?? container).scrollIntoView({ block: "start", behavior: calm() });
    };
    useEffect(() => { if (initialTarget) { kept.current = initialTarget; pick(initialTarget); } }, [initialTarget && targetKey(initialTarget)]);
    useEffect(() => { answers.current.clear(); setVersion(n => n + 1); setPrices(null); }, [catalogId, finish, firstEdition]);
    // The card itself first: one cached catalog read. Its TCGplayer prices stand in only when the value can't be loaded.
    useEffect(() => {
        const controller = new AbortController();
        fetchCardPrices({ catalogId, finish, firstEdition, ...card && { photo: false } }, controller.signal).then(result => { if (!controller.signal.aborted) setPrices(result); }, () => {});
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
            const key = targetKey(item), held = answers.current.get(key);
            if (held && !waiting.current.has(key) && !(held.salesWaiting && salesAsked)) continue;
            fetchCardValue({ catalogId, finish, firstEdition, target: item, ...!salesAsked && { salesLater: true }, ...(remember && sameTarget(item, kept.current ?? ANY) && sameTarget(item, target) && { remember }) }, controller.signal, result => {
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
    }, [catalogId, finish, firstEdition, targetKey(target), attempt, salesAsked]);

    const answer = answers.current.get(targetKey(target)) ?? null;
    const current = useMemo(() => {
        if (!answer || answer.salesWaiting || !sameTarget(answer.target, ANY)) return answer;
        const market = mixedPrice(answer.tcgplayer ?? [], answer.mix);
        const quote = valueChartPrice(answer.target, salesToPrice(answer.sales), answer.checkedAt.slice(0, 10), market);
        return { ...answer, pokescout: quote && { ...quote, auction: null } };
    }, [answer]);
    // Older sales join the price, the chart and the list together. The other selections are worked out again when they're next picked.
    const [olderFor, setOlderFor] = useState<string | null>(null);
    const [olderFailed, setOlderFailed] = useState(false);
    const olderStop = useRef<AbortController | null>(null);
    useEffect(() => () => { olderStop.current?.abort(); setOlderFor(null); setOlderFailed(false); }, [catalogId, finish, firstEdition, targetKey(target)]);
    const loadOlder = () => {
        const key = targetKey(target), controller = olderStop.current = new AbortController();
        setOlderFor(key); setOlderFailed(false);
        fetchCardValue({ catalogId, finish, firstEdition, target, older: true }, controller.signal).then(result => {
            if (controller.signal.aborted) return;
            setOlderFailed(result.sales.length <= (answers.current.get(key)?.sales.length ?? 0) && result.salesCoverage?.older === true);
            answers.current.clear();
            answers.current.set(key, result);
            setOlderFor(null);
        }, () => { if (!controller.signal.aborted) { setOlderFor(null); setOlderFailed(true); } });
    };
    // Any raw answer carries every condition's estimate and the condition mix.
    const rawAnswer = current?.target.kind === "raw" ? current : [...answers.current.values()].find(answer => answer.target.kind === "raw" && !answer.salesWaiting) ?? null;
    const requestedEdition = firstEdition ? "first-edition" : expectedEdition ?? card?.edition;
    // TCGplayer's prices wait for the newer of the two reports, so the number never changes in view. Every raw answer carries the same list.
    const settled = [current, ...answers.current.values()].find(answer => answer?.target.kind === "raw" && !waiting.current.has(targetKey(answer.target)));
    const tcgplayer = settled?.tcgplayer ?? (error ? prices?.tcgplayer ?? null : null);
    const known = current?.printing ?? prices?.printing;
    const identity: ValueCard | undefined = card ?? (known && { name: known.name, set: known.set, number: known.number, finish: known.finish, firstEdition: known.edition === "first-edition", image: known.image });
    const set = identity?.set.replace(/\s*\((?:Shadowless|Unlimited|1st Edition)\)$/i, "");
    const edition = firstEdition || identity?.firstEdition || known?.edition === "first-edition" ? "1st Edition"
        : /shadowless/i.test(identity?.set ?? "") || known?.edition === "shadowless" ? "Shadowless"
        : set === "Base Set" || identity?.edition === "unlimited" || known?.edition === "unlimited" || /^unlimited\b/i.test(known?.variant ?? "") ? "Unlimited" : "";
    const quote = current?.sold?.find(row => row.source === "justtcg");
    const quotePending = waiting.current.has(targetKey(target));
    const loading = !current && !error;
    const salesHeld = current?.salesWaiting ? null : current;
    const estimates = !mint && !(current?.salesWaiting && !salesAsked) && <Estimates edition={edition} target={target} current={salesHeld} rawAnswer={rawAnswer} tcgplayer={tcgplayer} error={error} />;
    const suspect = tcgplayer ? wrongPrices(tcgplayer, rawAnswer?.conditions) : [];
    const blended = tcgplayer && rawAnswer ? mixedPrice(tcgplayer, rawAnswer.mix) : null;
    const comparison = !error && target.kind === "raw" && !mint && !!tcgplayer?.length && <section className={styles.comparison} aria-label="TCGplayer prices by condition">
        <h4>TCGplayer market prices</h4>
        <div className={styles.comparisonRows}>
            {(["any", ...CONDITION_CODES] as const).map(condition => {
                const label = condition === "any" ? "Weighted average" : CONDITION_NAMES[condition];
                const price = condition === "any" ? blended : tcgplayer.find(row => row.condition === condition)?.price;
                const flagged = condition === "any" ? suspect.some(code => rawAnswer?.mix[code]) : suspect.includes(condition);
                return <button key={condition} type="button" aria-pressed={target.condition === condition}
                    onClick={() => pick({ kind: "raw", condition })}>
                    <span>{label}</span><strong>{flagged ? "Check price" : price == null ? "—" : money(price)}</strong>
                </button>;
            })}
        </div>
        <p>The average reflects the condition mix of recent eBay sales.</p>
    </section>;
    const estimatesLead = !phone || sameTarget(target, ANY);
    const fromScan = suggestions.length > 0 && <div className={styles.chips} role="group" aria-label="From your scan">
        <span className={styles.fieldLabel}>From your scan</span>
        {suggestions.map(item => <button key={item.label} type="button" className={styles.chip} aria-pressed={!mint && sameTarget(item.target, target)} onClick={() => pick(item.target)}>{item.label}</button>)}
    </div>;
    const choices = <Choices target={target} mint={mint} onPick={pick} onMint={() => choose(NEAR_MINT, { asMint: true })} />;
    const activity = !mint && current?.sold && <div className={styles.marketActivity} aria-live="polite">
        <strong>JustTCG</strong>
        {quotePending ? <span>Loading sales…</span>
            : quote?.periods?.some(window => window.sales !== null) ? quote.periods.filter(window => window.sales !== null).map(window => <span key={window.days}>
                {[`${window.days} days`, salesCount(window), averageText(window)].filter(Boolean).join(" · ")}
            </span>) : <span>Sales unavailable for this selection</span>}
    </div>;
    const marketPrice = target.kind === "raw" ? tcgplayer?.find(row => row.condition === target.condition)?.price ?? null : null;
    const picture = identity && (identity.photo === "waiting" ? <EmptyPhoto className={styles.art} waiting /> : <StockPhoto where="check-value" printing={{ catalogId, name: identity.name, set: identity.set, number: identity.number || null,
                    edition: requestedEdition ?? (edition === "1st Edition" ? "first-edition" : edition === "Shadowless" ? "shadowless" : "unlimited"),
                    finish: identity.finish }} sources={[identity.image]} className={styles.art} alt={`${identity.name}, ${identity.set}`}
                    fallback={identity.photo === "none" || scanned && !identity.image ? <EmptyPhoto className={styles.art}>No picture yet</EmptyPhoto> : null} />);
    const scanRaw = scanned && target.kind === "raw" && !mint;
    const sentence = (phone || scanned) && identity && <ValueSentence scanned={scanned} scanPhoto={scanPhoto} card={{ name: identity.name, set: set ?? "", number: identity.number }} target={target} mint={mint} editions={editions} open={word} onOpen={setWord} onClose={closeWord}
        price={error ? "" : current?.salesWaiting && !salesAsked ? marketPrice === null ? "" : money(marketPrice) : !salesHeld || quotePending ? null : mint || !salesHeld.pokescout ? "" : money(salesHeld.pokescout.price)} sticks={!foldSales}
        onPick={(next, more) => choose(next, { more })} onMint={() => choose(NEAR_MINT, { asMint: true })} onUp={() => frame.current?.scrollIntoView({ block: "start", behavior: calm() })} />;
    const price = <div ref={priceColumn} tabIndex={-1} className={styles.block} aria-live="polite" style={{ minHeight: !mint && (loading || quotePending || current?.salesWaiting && salesAsked) && held.price || undefined }}>
        {!mint && !error && current?.salesWaiting && !salesAsked ? <MarketFirst edition={edition} target={target} price={marketPrice} onSales={() => { hold(); setSalesAsked(true); priceColumn.current?.focus({ preventScroll: true }); }} />
            : <OurPrice phone={phone} edition={edition} target={target} mint={mint} current={salesHeld} settling={quotePending} error={error} onRetry={() => setAttempt(n => n + 1)} onPick={pick}
            inStore={inStore} onInStore={() => setInStore(open => !open)} />}
        {inStore && !mint && <StoreOffer target={target} pokescout={salesHeld ? salesHeld.pokescout ?? null : undefined} settling={quotePending} onPick={pick} onClose={closeStore} />}
        {estimatesLead && estimates}
    </div>;
    return <section ref={frame} className={styles.frame} aria-label="Card value" aria-busy={loading || quotePending || (!error && !!current?.salesWaiting && salesAsked)}>
    <div className={styles.panel} data-scan={scanRaw || undefined} data-folds={foldSales || undefined}>
        <div className={styles.side}>
            {identity && <div className={styles.identity}>
                {scanned && editions ? <button type="button" className={styles.pictureButton} aria-label="Choose edition from card picture" aria-expanded={word === "edition"}
                    onKeyDown={event => { if (event.key === "Escape" && word) { event.preventDefault(); closeWord(); } }}
                    onClick={() => setWord(word === "edition" ? null : "edition")}>{picture}</button> : picture}
                <div className={styles.named}>
                    <h3>{identity.name}</h3>
                    <p>{[set, !editions && edition, identity.number, FINISH_NAMES[identity.finish]].filter(Boolean).join(" · ")}</p>
                    {onChangePrinting && <button type="button" className={styles.change} onClick={onChangePrinting}>Change printing</button>}
                </div>
            </div>}
            {sentence}
            {phone && !scanned && <>{editions?.guessed && <p className={styles.basis}>Edition picked from your photo. Tap it to change it.</p>}{fromScan}</>}
            {!phone && !scanRaw && price}
            {!phone && <>{fromScan}{!scanned && choices}{activity}</>}
        </div>
        <div ref={chartColumn} className={styles.side} style={{ minHeight: !mint && loading && held.chart || undefined }}>
            {phone && mint && price}
            <div ref={graph} tabIndex={-1} role="group" aria-label="Price history" style={{ minHeight: phone && !mint && loading && held.graph || undefined }}>
                {mint ? <div className={styles.mintGraph}><h4>Mint price over time</h4><p>The line starts once enough sold copies are graded Mint.</p></div>
                    : current ? <TrendGraph key={targetKey(current.target)} phone={phone} value={current} settling={quotePending} filter="all" mix={rawAnswer?.mix ?? null} tcgplayer={tcgplayer} firstEdition={firstEdition} />
                    : loading && <div className={styles.graphWait} aria-hidden="true" />}
            </div>
            {comparison}
            {scanRaw && !error && salesHeld?.pokescout
                ? <details className={styles.scanDetails}><summary>Price details and store offer</summary>{price}</details>
                : (phone || scanRaw) && !mint && price}
            {!mint && !estimatesLead && estimates}
            {!mint && salesHeld && <>
                {foldSales && <button type="button" className={styles.fold} aria-expanded={salesOpen} aria-controls={salesOpen ? salesId : undefined} onClick={() => setSalesOpen(open => !open)}>
                    {salesOpen ? "Hide" : "See"} {salesWords(salesHeld)}<span aria-hidden="true">{salesOpen ? "−" : "+"}</span></button>}
                {salesOpen && <div id={salesId}><Sources activity={phone && activity} value={salesHeld} tcgplayer={tcgplayer} tcgSales={quotePending ? "loading" : quote?.conditions ?? null}
                    filter={saleFilter} onFilter={next => { setAtChart(false); setSaleFilter(next); }} onChart={showChart}
                    older={{ load: loadOlder, loading: olderFor !== null, failed: olderFailed }} /></div>}
            </>}
        </div>
    </div>
    </section>;
}

export const FINISH_NAMES = { holo: "Holo", "reverse-holo": "Reverse holo", "non-holo": "Non-holo" } as const;
type Finish = keyof typeof FINISH_NAMES;
function salesWords({ sales }: CardValue) {
    const count = sales.filter(sale => sale.counted).length;
    return count ? `the ${count === 1 ? "sale" : `${count.toLocaleString("en-US")} sales`} behind this price` : "where this price comes from";
}
/** The value for any catalog card: asks for the finish first when the card has more than one. */
export function AnyCardValue({ catalogId, finishes, finish, edition, target, foldSales }: {
    catalogId: string; finishes: Finish[]; finish?: Finish; edition?: ValueCard["edition"]; target?: ValueTarget; foldSales?: boolean;
}) {
    const [chosen, setChosen] = useState<Finish | undefined>(finish ?? (finishes.length === 1 ? finishes[0] : undefined));
    return <div className={styles.any}>
        {finishes.length > 1 && <div className={styles.chips} role="group" aria-label="Finish">
            {finishes.map(item => <button key={item} type="button" className={styles.chip} aria-pressed={chosen === item} onClick={() => setChosen(item)}>{FINISH_NAMES[item]}</button>)}
        </div>}
        {chosen || finishes.length === 0 ? <CardValuePanel key={chosen ?? "only"} catalogId={catalogId} finish={chosen} expectedEdition={edition} initialTarget={target} foldSales={foldSales} />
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

/** While older sales come in, what eBay's sales say so far, so a wait at a shop counter isn't empty. Our own price still shows only once. */
function SalesLoading({ soFar }: { soFar?: number | null }) {
    return <div className={styles.salesLoading} role="status">
        <span>{soFar ? <>eBay sales so far: {money(soFar)}</> : "Checking recent sales…"}</span>
        <span className={styles.activity} aria-hidden="true" />
    </div>;
}
const PRICE_WHAT = { "buy-it-now": "Buy It Now, today", "all-sales": "On eBay, today", market: "Market price, today", nearby: "From nearby conditions, today" } as const;
/** Our own price, first and largest. */
function OurPrice({ phone, edition, target, mint, current, settling, error, onRetry, onPick, inStore, onInStore }: {
    phone: boolean; edition: string; target: ValueTarget; mint: boolean; current: CardValue | null; settling: boolean; error: string | null; onRetry: () => void; onPick: (target: ValueTarget) => void;
    inStore: boolean; onInStore: () => void;
}) {
    // The sales arrive a moment before the market price that counts with them: wait for both, so the number never changes in view.
    const any = target.kind === "raw" && target.condition === "any", ours = settling ? undefined : current?.pokescout;
    const what = [edition, any ? "" : mint ? "Mint" : targetLabel(target)].filter(Boolean).join(" · ");
    // With nothing to price this condition from, the two that sell most are one tap away.
    const sold = target.kind === "raw" ? (current?.conditions ?? []).flatMap(({ condition, salesUsed }) => condition !== "any" && condition !== target.condition && salesUsed > 0 ? [{ condition, salesUsed }] : [])
        .sort((a, b) => b.salesUsed - a.salesUsed).slice(0, 2) : [];
    // What counts as one more sale can move a price with few of them past them all, so it's named beside them.
    const beside = !ours || ours.salesUsed >= ESTIMATED_BELOW.raw ? "" : ours.nearby ? "nearby conditions" : ours.market !== null ? "TCGplayer's price" : "";
    const priced = !mint && !any && !error && ours;
    const estimated = !any && !mint && !error && ours?.estimated && <span className={styles.badge}>Estimated</span>;
    const store = priced && (target.kind === "raw" || target.qualifier === null) && <button type="button" className={styles.inStore} aria-expanded={inStore} onClick={onInStore}>In a store?</button>;
    const body = mint ? <>
            <p className={styles.wait}>No Mint price yet</p>
            <p className={styles.basis}>It will come only from sold copies whose photos we graded Mint.</p>
            <button type="button" className={styles.near} onClick={() => onPick(NEAR_MINT)}>See Near Mint{ours ? ` · ${money(ours.price)}` : ""}</button>
        </>
        : error ? <div className={styles.problem} role="alert"><p>{error}</p><button type="button" className={styles.retry} onClick={onRetry}>Try again</button></div>
        : !current || settling ? <><div className={styles.placeholder} aria-hidden="true" /><SalesLoading soFar={current?.estimate.price} /></>
        : !ours ? <>
            <p className={styles.wait}>Not enough {targetLabel(target)} sales to price it</p>
            {sold.length > 0 && <div className={styles.chips} role="group" aria-label="Conditions with sales">
                {sold.map(row => <button key={row.condition} type="button" className={styles.near} onClick={() => onPick({ kind: "raw", condition: row.condition })}>See {CONDITION_NAMES[row.condition]} · {row.salesUsed.toLocaleString("en-US")} {row.salesUsed === 1 ? "sale" : "sales"}</button>)}
            </div>}
            {target.kind === "graded" && <div className={styles.chips} role="group" aria-label="Nearby grades">
                {nearbyGrades(target).map(item => <button key={targetKey(item)} type="button" className={styles.chip} onClick={() => onPick(item)}>Try {targetLabel(item)}</button>)}
            </div>}
        </>
        : <>
            <div className={styles.prices}>
                <div><p className={`${styles.price} ${styles.big}`} data-long={ours.price >= 100 || undefined} key={targetKey(target) + current.checkedAt} data-reveal>{money(ours.price)}</p><p className={styles.kind}>{any ? "Across all conditions" : PRICE_WHAT[ours.basis]}</p></div>
                {ours.auction && <div className={styles.auction}><p className={styles.auctionPrice}>{money(ours.auction.price)}</p><p className={styles.kind}><span className={styles.keyAuction} />At auction</p></div>}
            </div>
            {any ? null : ours.basis === "nearby" ? <p className={styles.basis}>{phone && estimated && <>{estimated} </>}No recent {targetLabel(target)} sales. Worked out from {nearbyText(ours.nearby!)}, newest {dayLabel(ours.nearby!.lastSale).replace(" ", "\u00a0")}.</p>
                : <p className={styles.basis} title={ours.nearby ? `Counting as one more sale: a price worked out from ${nearbyText(ours.nearby)}` : ours.market === null ? undefined : "TCGplayer's market price counts as one more sale"}>{phone && estimated && <>{estimated} </>}{ours.lastSale ? "From " : ""}{basisText(ours, dayLabel, beside)}</p>}
            {!phone && store}
        </>;
    return <div className={styles.ours}>
        <p className={styles.oursHead}><span className={styles.keyPokescout} />Pokescout price {what && <span className={phone && priced ? styles.srOnly : styles.what}>{what}</span>}{!(phone && priced) && estimated}{phone && store}</p>
        {body}
    </div>;
}
/** TCGplayer's price for a card Movers looked up, with one button for its eBay sales and our own price. */
function MarketFirst({ edition, target, price, onSales }: { edition: string; target: ValueTarget; price: number | null; onSales: () => void }) {
    return <div className={styles.ours} data-market>
        <p className={styles.oursHead}><SourceIcon source="tcgplayer" />TCGplayer price <span className={styles.what}>{[edition, targetLabel(target)].filter(Boolean).join(" · ")}</span></p>
        {price === null ? <p className={styles.wait}>No {targetLabel(target)} price</p> : <p className={`${styles.price} ${styles.big}`} data-long={price >= 100 || undefined} data-reveal>{money(price)}</p>}
        <p className={styles.basis}>Our own price comes from recent eBay sales.</p>
        <button type="button" className={styles.near} onClick={onSales}>See our price and eBay sales</button>
    </div>;
}
function Estimates({ edition, target, current, rawAnswer, tcgplayer, error }: {
    edition: string; target: ValueTarget; current: CardValue | null; rawAnswer: CardValue | null; tcgplayer: Prices | null; error: string | null;
}) {
    const label = targetLabel(target), key = targetKey(target);
    const wrong = tcgplayer ? wrongPrices(tcgplayer, (current ?? rawAnswer)?.conditions) : [];
    let tcg: ReactNode;
    if (target.kind === "graded") tcg = <p className={styles.none}>TCGplayer doesn't price graded cards.</p>;
    else if (!tcgplayer) tcg = <div className={styles.placeholder} role="img" aria-label="Loading TCGplayer's prices" />;
    else if (target.condition === "any") {
        const mixed = rawAnswer ? mixedPrice(tcgplayer, rawAnswer.mix) : null;
        const sorted = tcgplayer.map(row => row.price).sort((a, b) => a - b);
        tcg = mixed !== null ? <><p className={styles.price} key={"t" + key} data-reveal>{money(mixed)}</p>
                <p className={styles.basis} title={mixText(rawAnswer!.mix)}>{wrong.some(condition => rawAnswer!.mix[condition]) ? "One of TCGplayer's prices for this card looks wrong" : "Market price for the same condition mix"}</p></>
            : sorted.length && sorted[0] === sorted.at(-1) ? <><p className={styles.price}>{money(sorted[0]!)}</p>
                <p className={styles.basis}>Market price · {tcgplayer.length === 1 ? CONDITION_NAMES[tcgplayer[0]!.condition] : "All listed conditions"}</p></>
            : sorted.length ? <><p className={styles.price} key="t-range">{money(sorted[0]!)} – {money(sorted.at(-1)!)}</p>
                <p className={styles.basis}>Market price, Damaged to Near Mint</p></>
            : <p className={styles.none}>TCGplayer has no prices for this printing.</p>;
    } else {
        const row = tcgplayer.find(item => item.condition === target.condition);
        tcg = row ? <><p className={styles.price} key={"t" + key} data-reveal>{money(row.price)}</p>
                {wrong.includes(row.condition) && <p className={styles.basis}>This price looks wrong</p>}</>
            : <p className={styles.none}>No {label} price</p>;
    }
    const estimate = current?.estimate;
    const sample = current && current.estimate.price !== null ? saleSample(current) : "";
    // The main price owns loading and retry. Keep the source tiles in place while it settles.
    const small = target.kind === "graded" || target.condition !== "any" || undefined;
    return <div className={styles.estimates} data-small={small}>
        <div className={styles.estimate} data-source="ebay" data-estimated={estimate?.estimated || undefined} data-in-condition={estimate?.inCondition} title={small && sample ? sample : undefined}>
            <p className={styles.from}><SourceIcon source="ebay" />{estimate ? "eBay sales" : "Recent sales"} {!small && <><span className={styles.what}>{[edition, label].filter(Boolean).join(" · ")}</span>{estimate?.estimated && <span className={styles.badge}>Estimated</span>}</>}</p>
            {error ? <p className={styles.none}>Couldn’t load</p>
                : !estimate ? <div className={styles.placeholder} aria-hidden="true" />
                : estimate.price === null ? <p className={styles.none}>{small ? "None to price from" : `Not enough ${label} sales to price it`}</p>
                : <><p className={styles.price} key={"e" + key + current!.checkedAt} data-reveal>{money(estimate.price)}</p>
                    {!small && <p className={styles.basis} title={current?.salesCoverage?.complete === false ? undefined : estimate.basis}>{sample}</p>}</>}
        </div>
        <div className={styles.estimate} data-source="tcgplayer">
            <p className={styles.from}><SourceIcon source="tcgplayer" />TCGplayer {!small && <span className={styles.what}>{[edition, label].filter(Boolean).join(" · ")}</span>}</p>
            {tcg}
        </div>
        <p className={styles.credit}>Sales and prices from PKMNPrices, a card price service.</p>
    </div>;
}

const CONDITION_WORDS: Partial<Record<RawConditionFilter, ConditionCode>> = { "near-mint": "NM", "lightly-played": "LP", "moderately-played": "MP", "heavily-played": "HP", damaged: "DMG" };
/** A phone's whole choice of copy, said with its price: "A Near Mint Unlimited copy sells for $30.84". The lit words open the
 * search box's own choices. */
function ValueSentence({ scanned, scanPhoto, card, target, mint, editions, price, sticks, open, onOpen, onClose, onPick, onMint, onUp }: {
    scanned?: boolean; scanPhoto?: string;
    card: { name: string; set: string; number: string }; target: ValueTarget; mint: boolean; editions: Parameters<typeof CardValuePanel>[0]["editions"]; /** Null while it is worked out, and empty when there is none. */ price: string | null; sticks: boolean;
    open: "condition" | "edition" | null; onOpen: (word: "condition" | "edition" | null) => void; onClose: () => void; onPick: (target: ValueTarget, more?: boolean) => void; onMint: () => void; onUp: () => void;
}) {
    const graded = target.kind === "graded" ? target : null, any = !mint && sameTarget(target, ANY);
    // Going back to raw or graded returns to what was chosen in it.
    const last = useRef<{ raw: ValueTarget; graded: ValueTarget }>({ raw: ANY, graded: { kind: "graded", grader: "PSA", grade: "9", qualifier: null } });
    last.current[target.kind] = target;
    const peek = useCardPeek({ name: card.name, set: card.set, number: card.number }, open === "edition" || open === "condition" && graded !== null);
    const shown: SearchInput = { ...initialSearch, name: card.name, set: card.set, number: card.number, edition: editions?.value ?? "any",
        ...graded ? { grader: graded.grader, grade: graded.grade } : { condition: mint ? "mint" : Object.entries(CONDITION_WORDS).find(([, code]) => target.kind === "raw" && code === target.condition)?.[0] ?? "any" } };
    function choose(changes: Partial<SearchInput>) {
        if (changes.edition) { close(); if (changes.edition !== editions!.value) editions!.onPick(changes.edition as PhotoEdition); return; }
        if (changes.grader && changes.grader !== "raw") { onPick({ kind: "graded", grader: changes.grader as "PSA", grade: changes.grade!, qualifier: null }, changes.grader !== graded?.grader); return; }
        if (graded && changes.grader === "raw") { onPick(last.current.raw, true); return; }
        if (scanned) trigger.current?.focus({ preventScroll: true });
        if (changes.condition === "mint") onMint();
        else onPick({ kind: "raw", condition: CONDITION_WORDS[changes.condition as RawConditionFilter] ?? "any" });
    }
    const toggle = (word: "condition" | "edition") => () => onOpen(open === word ? null : word);
    const condition = <SmartWord kind="condition" label="Condition" value={any ? "" : mint ? "Mint" : targetLabel(target)} open={open === "condition"} onOpen={toggle("condition")} />;
    const edition = editions && <SmartWord kind="edition" label="Edition" value={editionLabels[editions.value]!} open={open === "edition"} onOpen={toggle("edition")} />;
    const article = graded?.grader === "SGC" ? "An" : "A";
    const options = open && <SearchChoices kind={open} panelRef={null} onClose={close} shown={shown} card={peek.card} settled={peek.settled} choose={(_, changes) => choose(changes)}
            sets={{ name: card.name, picks: [], loading: false, chosen: card.set, onPick: () => {} }} priced={{ editions: editions?.choices ?? [], closeups: scanned }} />;
    const trigger = useRef<HTMLButtonElement | null>(null), editionTrigger = useRef<HTMLButtonElement | null>(null);
    function close() {
        onClose();
        if (scanned) (open === "edition" ? editionTrigger : trigger).current?.focus({ preventScroll: true });
    }
    useBack(!!scanned && !!open, close);
    if (scanned) return <div className={styles.scanControls} onKeyDown={event => {
        if (open && event.key === "Escape") { event.preventDefault(); close(); }
    }}>
        {editions && <div className={styles.scanEdition}>
            <b>{editionLabels[editions.value]}</b>
            <button type="button" data-change-edition ref={editionTrigger} className={styles.change} aria-expanded={open === "edition"}
                onClick={toggle("edition")}>Change edition</button>
        </div>}
        <InlinePicker open={open === "edition"}>
            {scanPhoto && <img className={styles.original} src={scanPhoto} alt="Your scan" />}
            {open === "edition" && options}
        </InlinePicker>
        {!graded && !mint && <div className={styles.scanPrice} aria-live="polite">
            <span>Pokescout estimate</span><strong>{price === "" ? "Price unavailable" : price ?? "…"}</strong>
        </div>}
        <div className={styles.scanCondition}>Condition
            <button type="button" ref={trigger} aria-expanded={open === "condition"} onClick={toggle("condition")}>
                {any ? "All conditions" : mint ? "Mint" : targetLabel(target)} <span aria-hidden="true">{open === "condition" ? "⌃" : "⌄"}</span>
            </button>
        </div>
        <InlinePicker open={open === "condition"}>{open === "condition" && options}</InlinePicker>
    </div>;
    return <SmartSentence onClose={onClose} brief={sticks && <><button type="button" className={styles.briefName} aria-label={`Back up to ${card.name}`} onClick={onUp}>{card.name}</button>{condition}{price && <span className={styles.briefPrice}>{price}</span>}</>}
        choices={options}>
        {any ? <>Any {condition} {edition} <span className={styles.sells}>{price === "" ? "Price unavailable" : <b>{price ?? "..."}</b>}</span></> : <>{article} {condition} {edition}{edition && " "}copy <span className={styles.sells} data-own-line={!edition || undefined}>{price === "" ? "has no price yet" : <>sells for <b>{price ?? "…"}</b></>}</span></>}
    </SmartSentence>;
}

/** Animate the space in the layout without leaving hidden controls in the tab order. */
function InlinePicker({ open, children }: { open: boolean; children: ReactNode }) {
    const panel = useRef<HTMLDivElement>(null);
    const height = useRef(0);
    useLayoutEffect(() => {
        const element = panel.current!;
        const from = height.current, to = open ? element.scrollHeight : 0;
        height.current = to;
        const observer = new ResizeObserver(() => { if (open) height.current = element.scrollHeight; });
        observer.observe(element);
        const motion = from !== to && !window.matchMedia("(prefers-reduced-motion: reduce)").matches
            ? element.animate([{ height: from + "px" }, { height: to + "px" }], { duration: 180, easing: "ease-out" }) : null;
        return () => { observer.disconnect(); motion?.cancel(); };
    }, [open]);
    return <div ref={panel} className={styles.inlinePicker}>{open && children}</div>;
}

/** Condition chips for a raw card, then graded chips with the grade beside the chosen company. */
function Choices({ target, mint, onPick, onMint }: { target: ValueTarget; mint: boolean; onPick: (target: ValueTarget) => void; onMint: () => void }) {
    const graded = target.kind === "graded" ? target : null;
    const grade = graded?.grade ?? "9";
    return <div className={styles.choices}>
        <div className={styles.chips} role="group" aria-label="Condition">
            <span className={styles.fieldLabel}>Condition</span>
            {(["any", "Mint", ...CONDITION_CODES] as const).map(condition => <button key={condition} type="button" className={styles.chip}
                aria-pressed={condition === "Mint" ? mint : !mint && target.kind === "raw" && target.condition === condition}
                aria-label={condition === "any" ? "Any condition" : condition === "Mint" ? condition : CONDITION_NAMES[condition]}
                onClick={() => condition === "Mint" ? onMint() : onPick({ kind: "raw", condition })}>{condition === "any" ? "Any" : condition}</button>)}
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

/** Extend the first available price to the left edge without adding sales to the history. */
function extendHistory<T extends DailyPrice>(line: T[], start: string): T[] {
    const first = line[0];
    if (!first || first.date <= start) return line;
    return [...daysFrom(start, first.date).slice(0, -1).map(date => ({ ...first, date })), ...line];
}

const RANGES = [30, 90, 180, 365] as const;
/** The chart says where the eBay line starts once it misses more than this much of the range. */
const LATE_SHARE = 1 / 3;
/** The chart's height on a phone, short enough to end above the tab bar. CardValue.module.css waits with the same number. */
const PHONE_CHART = 168;
/** The selection over time, as all sales or by how they sold, over the same days.
 * All: what it sold for on eBay, TCGplayer's daily price and, when given, Pokescout's estimate. A specific condition
 * or grade uses its own matching sales; Any condition uses PKMNPrices' daily medians of raw sales in every condition.
 * Buy It Now or Auction: two eBay lines from the same checked sales, each priced the way the value is. The chosen one stands out.
 * No line breaks: a day without a price keeps the last one. */
function TrendGraph({ phone, value, settling, filter, mix, tcgplayer, firstEdition }: { phone: boolean; value: CardValue; settling: boolean; filter: SaleFilter; mix: CardValue["mix"] | null; tcgplayer: Prices | null; firstEdition: boolean }) {
    // Start raw cards at 30D. A slab can need a longer range to show its recent sales.
    const [range, setRange] = useState<typeof RANGES[number]>(() => fittingRange(value));
    const [volume, setVolume] = useState<DailyVolume[] | "failed" | null>(null);
    const graded = value.target.kind === "graded";
    const condition = value.target.kind === "raw" ? value.target.condition : null;
    const specific = graded || condition !== "any";
    // The TCGplayer line: the chosen condition's price, or for "any condition" the main conditions of the eBay sales' mix
    // (each at least 15% of it), weighted by their shares. Each condition's history costs credits, so the small ones are left out.
    // TCGplayer has no price for a slab: the Near Mint card's isn't drawn, but Pokescout's line follows it before the slab's first sales.
    const shares = useMemo<Partial<Record<ConditionCode, number>>>(() => condition === "any" ? mainConditions(mix ?? {}) : { [condition ?? "NM"]: 1 }, [condition, mix && JSON.stringify(mix)]);
    const [histories, setHistories] = useState<Partial<Record<ConditionCode, DailyPrice[]>> | "failed" | null>(null);
    // The longest one read, so a shorter chart doesn't take the longer price changes away.
    const [longest, setLongest] = useState<{ range: number; days: DailyPrice[] } | null>(null);
    useEffect(() => {
        const codes = Object.keys(shares) as ConditionCode[];
        if (!codes.length) { setHistories({}); return; }
        const controller = new AbortController();
        setHistories(null);
        Promise.all(codes.map(code => fetchConditionHistory(value.printing.catalogId, value.printing.finish, code, range, controller.signal, firstEdition).then(body => [code, body.days] as const)))
            .then(entries => {
                if (controller.signal.aborted) return;
                setHistories(Object.fromEntries(entries));
                setLongest(before => before && before.range > range ? before : { range, days: entries[0]?.[1] ?? [] });
            },
                () => { if (!controller.signal.aborted) setHistories("failed"); });
        return () => controller.abort();
    }, [value.printing.catalogId, value.printing.finish, firstEdition, shares, range]);
    useEffect(() => {
        // Raw cards use PKMNPrices' own daily counts, which come with the days before the range its first medians need. Their graded counts mix every grade, so a slab's graph counts its own sales.
        if (specific) { setVolume(null); return; }
        const controller = new AbortController();
        setVolume(null);
        fetchSaleVolume(value.printing.catalogId, value.printing.finish, false, range, controller.signal, firstEdition)
            .then(body => { if (!controller.signal.aborted) setVolume(body.days); },
                () => { if (!controller.signal.aborted) setVolume("failed"); });
        return () => controller.abort();
    }, [value.printing.catalogId, value.printing.finish, firstEdition, specific, range]);

    // The server priced the card on this day, in UTC. In the evening here it is already tomorrow there.
    const today = centralDay(value.checkedAt), pricedOn = value.checkedAt.slice(0, 10);
    const rangeStart = isoDay(Date.parse(today) - range * DAY_MS);
    // Older sales than today's price needs too: each day of a line picks its own, so a busy card's line reaches as far back as its sales.
    const priceable = useMemo(() => salesToPrice(value.sales), [value]);
    // Every day with sales, before the range too (for the median window).
    const allDays = useMemo(() => {
        if (!specific) return Array.isArray(volume) ? volume.filter(day => day.sales > 0).sort((a, b) => a.date.localeCompare(b.date)) : [];
        const counts = new Map<string, number>();
        for (const sale of priceable) if (sale.counted || sale.reason === "outside-window") counts.set(sale.soldOn, (counts.get(sale.soldOn) ?? 0) + 1);
        return [...counts.entries()].map(([date, sales]) => ({ date, sales, median: null })).sort((a, b) => a.date.localeCompare(b.date));
    }, [volume, specific, priceable]);
    // Raw cards use every available sale. Graded cards retain their sample threshold.
    let running = 0;
    const firstSales = allDays.find(day => (running += day.sales) >= WINDOW_SALES)?.date ?? allDays[0]?.date;
    const tcgFirst = histories && histories !== "failed" ? (Object.keys(shares) as ConditionCode[]).map(code => histories[code]?.map(day => day.date).sort()[0]).filter((day): day is string => !!day).sort().at(-1) : undefined;
    const from = (first: string | undefined) => first && first > rangeStart && first <= today ? first : rangeStart;
    const earliest = from(graded ? firstSales : allDays[0]?.date);
    const fullEbay = useMemo(() => specific ? priceLine(priceable, daysFrom(earliest, today), pricedOn)
        : rollingMedian(allDays.flatMap(day => day.median ? [{ date: day.date, price: day.median, count: day.sales }] : []), earliest, today).line, [specific, priceable, allDays, earliest, today, pricedOn]);
    // While PKMNPrices was still starting to collect a card's sales, it caught only a few a day and their medians swing: the
    // source lines start on the first day whose last two weeks hold at least half the card's usual two weeks of sales (the
    // median over its last 30 days). A card that is always quiet keeps its whole history.
    const salesIn14 = (day: string) => allDays.filter(item => item.date <= day && item.date > isoDay(Date.parse(day) - 14 * DAY_MS)).reduce((sum, item) => sum + item.sales, 0);
    const recentDays = Array.from({ length: 30 }, (_, back) => isoDay(Date.parse(today) - back * DAY_MS)).map(salesIn14).sort((a, b) => a - b);
    const usual = recentDays[15] ?? 0;
    const sourceStart = graded && usual >= WINDOW_SALES ? fullEbay.find(point => salesIn14(point.date) * 2 >= usual)?.date ?? earliest : earliest;
    const ebayLine = useMemo(() => {
        if (graded) return fullEbay.filter(point => point.date >= sourceStart);
        const line = [...fullEbay];
        if (value.estimate.price !== null) {
            if (line.at(-1)?.date === today) line.pop();
            line.push({ date: today, price: value.estimate.price, count: value.estimate.salesUsed });
        }
        // Never project the first supported eBay estimate back onto earlier dates.
        return line;
    }, [fullEbay, graded, value, today, sourceStart]);
    // TCGplayer history ends on the current market price.
    const tcgStart = from(tcgFirst), lineStart = tcgFirst && tcgStart < sourceStart ? tcgStart : sourceStart;
    const tcgLine = useMemo(() => {
        if (!histories || histories === "failed") return [];
        const line = combineHistories(endOn(histories, tcgplayer ?? [], today), shares, tcgStart, today);
        const mixed = !specific && tcgplayer ? mixedPrice(tcgplayer, value.mix) : null;
        if (mixed && line.at(-1)?.date === today) line[line.length - 1] = { date: today, price: mixed };
        return graded ? line : extendHistory(line, rangeStart);
    }, [histories, tcgplayer, shares, tcgStart, today, specific, value.mix, graded, rangeStart]);
    // Drawn with the price above it, once the market price that counts with it is in.
    const ours = settling ? null : value.pokescout;
    const computed = useMemo(() => ours ? pokescoutLine(value.target, priceable, ours, tcgLine, daysFrom(lineStart, today), allDays.length ? sourceStart : undefined) : [], [value, priceable, ours, tcgLine, lineStart, sourceStart, allDays, today]);
    const oursLine = useMemo(() => graded ? computed : extendHistory(computed, rangeStart), [computed, graded, rangeStart]);
    // How far this condition's own market price moved. A price that looks wrong says nothing about the card.
    const changes = useMemo(() => {
        if (graded || condition === "any" || histories === "failed") return [];
        if (!tcgplayer || !longest) return null;
        const now = wrongPrices(tcgplayer, value.conditions).includes(condition!) ? undefined : tcgplayer.find(row => row.condition === condition)?.price;
        return now ? priceChanges(longest.days, now, today) : [];
    }, [graded, condition, histories, tcgplayer, longest, value.conditions, today]);
    const moved = <PriceChanges changes={changes} condition={targetLabel(value.target)} dayLabel={dayLabel} />;
    // Auctions and Buy It Now: the same sales, split by how they sold.
    const typeLines = useMemo(() => {
        const kinds = salesByType(priceable);
        const line = (sales: CheckedSale[]) => {
            const points = sales.length < KIND_SALES ? [] : priceLine(sales, daysFrom(rangeStart, today), pricedOn).filter(point => point.count >= KIND_SALES);
            return points.length > 1 ? points : [];
        };
        return { auction: line(kinds.auction), fixed: line(kinds.fixed) };
    }, [priceable, rangeStart, today, pricedOn]);
    // A kind with too few sales for a line shows each one as a dot.
    const dots = useMemo(() => {
        const kinds = salesByType(priceable);
        return (["fixed", "auction"] as const).flatMap(kind => typeLines[kind].length ? [] : pickSales(kinds[kind], pricedOn).used.filter(sale => sale.soldOn >= rangeStart && sale.soldOn <= today).map(sale => ({ kind, sale })));
    }, [priceable, typeLines, rangeStart, today, pricedOn]);
    // How often it sells is counted over the days the saved sales reach back, which can be far fewer than the price's window.
    const windowStart = value.estimate.windowDays ? isoDay(Date.parse(today) - value.estimate.windowDays * DAY_MS) : rangeStart;
    const oldestSaved = value.salesCoverage?.complete === false ? value.sales.map(sale => sale.soldOn).sort()[0] : undefined;
    const paceStart = oldestSaved && oldestSaved > windowStart ? oldestSaved : windowStart;
    const kinds = salesListed(value).kinds, chosen = shownFilter(filter, kinds), comparing = chosen !== "all";
    const quiet = (kind: SaleKind) => comparing && chosen !== kind || undefined;
    const series: { id: "ebay" | "tcgplayer" | "pokescout" | "auction"; name: string; line: DailyPrice[]; look: string | undefined }[] = (comparing
        ? [{ id: "ebay" as const, name: "Buy It Now", line: typeLines.fixed, look: styles.ebayLine }, { id: "auction" as const, name: "Auction", line: typeLines.auction, look: styles.auctionLine }]
        : [{ id: "tcgplayer" as const, name: "TCGplayer", line: graded ? [] : tcgLine, look: styles.line }, { id: "ebay" as const, name: "eBay sold", line: ebayLine, look: styles.ebayLine },
            { id: "pokescout" as const, name: "Pokescout", line: oursLine, look: styles.pokescoutLine }]).filter(item => item.line.length);
    // The chosen kind is drawn last, over the other.
    if (chosen === "fixed") series.reverse();
    const shownDots = comparing && specific ? dots : [];
    const firstShown = [...series.map(item => item.line[0]!.date), ...shownDots.map(dot => dot.sale.soldOn)].sort()[0];
    const start = graded && series.length && firstShown ? firstShown : rangeStart;
    const spanDays = Math.round((Date.parse(today) - Date.parse(start)) / DAY_MS);
    const single = !comparing && oursLine.length === 1 ? oursLine[0] : undefined;
    const prices = [...series.flatMap(item => item.line.map(point => point.price)), ...shownDots.map(dot => dot.sale.price)];
    const [graphRef, width] = useWidth();
    const [selectedDay, setHover] = useState<string | null>(null);
    // A tap leaves the day visible until the next scroll, blur or dismissal.
    const bubble = useRef<HTMLDivElement>(null);
    const [touched, setTouched] = useState(false);
    useEffect(() => {
        if (!touched || !selectedDay) return;
        const away = () => setHover(null);
        window.addEventListener("scroll", away, { passive: true, once: true });
        return () => window.removeEventListener("scroll", away);
    }, [touched, selectedDay]);
    const hover = selectedDay && selectedDay >= start && selectedDay <= today ? selectedDay : null;
    const compactTip = phone || touched;
    useLayoutEffect(() => {
        const tip = bubble.current;
        if (!tip || !hover || !compactTip) return;
        const plot = tip.parentElement!.getBoundingClientRect();
        // Prefer the space above the plot. If it has scrolled offscreen, stay below the sticky header.
        tip.style.setProperty("--plot-top", plot.top + "px");
    }, [hover, compactTip, width]);
    const what = targetLabel(value.target);
    const tcgName = condition === "any" ? `TCGplayer, ${Object.keys(shares).join(" + ") || "condition"} mix` : `TCGplayer ${what}`;
    const noVolume = !specific && volume === "failed";
    const rangeName = range === 365 ? "year" : `${range} days`;
    const dotsOf = (kind: SaleKind) => typeLines[kind].length ? null : dots.filter(dot => dot.kind === kind).length;
    const sentence = comparing ? !specific ? "" : typeLines.auction.length && typeLines.fixed.length ? typeSentence(priceable, pricedOn)
        : dotSentence({ auction: dotsOf("auction"), fixed: dotsOf("fixed") }, rangeName)
        : noVolume ? "Sales volume unavailable" : specific ? paceSentence(allDays, paceStart, today, dayLabel)
        : volume ? paceSentence(allDays, isoDay(Date.parse(today) - 30 * DAY_MS), today, dayLabel) : "";
    // Said so the eBay line's later start doesn't read as "no sales until then". The other view keeps its place, so nothing below moves.
    const ebayStart = ebayLine[0]?.date;
    const late = graded && ebayLine.length > 0 && !!lineStart && (Date.parse(sourceStart) - Date.parse(lineStart)) > (Date.parse(today) - Date.parse(lineStart)) * LATE_SHARE;
    // With no Near Mint price to follow, a slab's graph is its own sales, so a range past the first of them would draw the same chart again.
    const offered = graded && histories && !tcgFirst ? RANGES.filter((days, index) => !index || days === range || isoDay(Date.parse(today) - RANGES[index - 1]! * DAY_MS) > (allDays[0]?.date ?? today)) : RANGES;
    const ranges = offered.length > 1 && <div className={styles.ranges} role="group" aria-label="Range">{offered.map(days => <button key={days} type="button" aria-pressed={range === days} onClick={() => { setRange(days); setHover(null); }}>{days === 365 ? "1Y" : `${days}D`}</button>)}</div>;
    const pace = !value.salesWaiting && <p className={styles.sentence}>{comparing && (["auction", "fixed"] as const).map(kind => dotsOf(kind) ? <i key={kind} className={styles.keyDot} data-kind={kind} /> : null)}{sentence}{!comparing && !graded && !noVolume && ebayStart && ebayStart > start && <> eBay history starts {dayLabel(ebayStart)}.</>}{late && <span data-hidden={comparing || undefined} aria-hidden={comparing || undefined}> The eBay line starts {dayLabel(sourceStart)}.</span>}</p>;
    // A phone keeps one line above the chart, its title and range, so the chart sits as high as it can. The rest follows it.
    const head = phone ? <div className={styles.graphHead} data-line><figcaption>{hover ? dayLabel(hover) : comparing ? "Sold on eBay" : "Price over time"}<span className={styles.chartCondition}>{what}</span></figcaption>{ranges}</div> : <>
        <div className={styles.graphHead}>
            <figcaption>{comparing ? "What it sold for on eBay" : "Price over time"} · {what}</figcaption>
            {ranges}
        </div>
        {pace}
        {moved}
    </>;
    const foot = phone && <>{moved}{pace}</>;
    const waiting = !comparing && ((volume === null && !specific) || histories === null);
    if (chosen !== "all" && !specific) return <figure className={styles.graph}>{head}
        <p className={styles.pickCondition}>Choose a condition or grade above to see {chosen === "auction" ? "auction" : KIND_NAMES.fixed} prices. With every condition mixed, a worn copy sold at auction would look like a bargain.</p>{foot}</figure>;
    if (waiting || !prices.length) return <figure className={styles.graph}>{head}
        {waiting && phone && <p className={styles.readout} aria-hidden="true">&nbsp;</p>}
        {waiting ? <div className={styles.graphBox}><div className={styles.graphWait} data-chart aria-hidden="true" /><p className={styles.waitNote}>Loading the price history…</p>
            <p className={styles.tipHint} data-hidden aria-hidden="true">Touch the chart to read a day.</p></div> : null}
        {!comparing && !waiting && <p className={styles.graphNote}>{histories === "failed" || volume === "failed" ? "Price history couldn’t be loaded."
            : value.sales.some(sale => sale.counted && sale.soldOn >= rangeStart) ? "Not enough price history to draw a chart."
            : `No ${graded ? what : "raw"} sales to chart in the last ${rangeName}.`}</p>}{foot}</figure>;

    // Wide screens get a tall chart: about a third as tall as it is wide.
    const W = Math.max(280, width), H = Math.round(Math.min(400, Math.max(phone ? PHONE_CHART : 240, W * 0.32))), pad = phone ? { left: 48, right: 10, top: 10, bottom: 26 } : { left: 56, right: 84, top: 16, bottom: 30 };
    const plotH = H - pad.top - pad.bottom, plotW = W - pad.left - pad.right;
    const x = (date: string) => pad.left + (spanDays ? (Date.parse(date) - Date.parse(start)) / (spanDays * DAY_MS) : 0.5) * plotW;
    const sorted = [...prices].sort((a, b) => a - b);
    const low = sorted[Math.floor(sorted.length * 0.02)]!, high = sorted[Math.ceil(sorted.length * 0.98) - 1]!;
    // A short history can be less than 2% of the combined series. Always include the estimate, and every dot, in the scale.
    const daily = comparing ? shownDots.map(dot => dot.sale.price) : oursLine.map(point => point.price);
    const [yMin, yMax, ticks] = niceScale(Math.max(0, Math.min(low, ...daily) * 0.97), Math.max(high, ...daily) * 1.03 || 1);
    const y = (price: number) => pad.top + plotH - (Math.min(Math.max(price, yMin), yMax) - yMin) / (yMax - yMin) * plotH;
    const path = (piece: DailyPrice[]) => piece.map(point => `${x(point.date)},${y(point.price)}`).join(" ");
    const dates = dateTicks(start, today, plotW);
    // A year back lands on the same day, so a long chart names the month and year instead.
    const tickLabel = spanDays > 300 ? monthLabel : dayLabel;
    const placed = placeDots(shownDots, x, y, dollars, { left: pad.left, right: W - pad.right, top: 0, bottom: pad.top + plotH });

    // Following the pointer (or a finger, or the arrow keys) snaps to the nearest day and shows what that day holds.
    // Among dots, days with nothing on them are passed over, and a dot wins over a line beside it.
    const readable = shownDots.length ? [...new Set([...series.flatMap(item => item.line.map(point => point.date)), ...shownDots.map(dot => dot.sale.soldOn)])].sort() : null;
    const dayAt = (clientX: number, box: DOMRect) => {
        const at = (clientX - box.left) / box.width * W, offset = Math.round((at - pad.left) / plotW * spanDays);
        const nearest = (days: string[]) => days.reduce((best, day) => Math.abs(x(day) - at) < Math.abs(x(best) - at) ? day : best);
        if (readable) {
            const dot = nearest(shownDots.map(item => item.sale.soldOn));
            return Math.abs(x(dot) - at) <= 12 ? dot : nearest(readable);
        }
        return isoDay(Date.parse(start) + Math.min(spanDays, Math.max(0, offset)) * DAY_MS);
    };
    const follow = (event: React.PointerEvent<SVGSVGElement>) => {
        if (!event.isPrimary) return;
        if (event.pointerType === "touch" && event.type === "pointerdown") event.currentTarget.setPointerCapture(event.pointerId);
        setTouched(event.pointerType === "touch");
        setHover(dayAt(event.clientX, event.currentTarget.getBoundingClientRect()));
    };
    const step = (event: React.KeyboardEvent<SVGSVGElement>) => {
        const move = { ArrowLeft: -1, ArrowDown: -1, ArrowRight: 1, ArrowUp: 1, Home: -spanDays, End: spanDays }[event.key];
        if (event.key === "Escape") { if (hover) event.preventDefault(); setHover(null); return; }
        if (move === undefined) return;
        setTouched(false);
        event.preventDefault();
        const from = hover ?? today;
        if (readable) {
            const next = move < 0 ? readable.filter(day => day < from) : readable.filter(day => day > from);
            setHover((event.key === "Home" ? readable[0] : event.key === "End" ? readable.at(-1) : move < 0 ? next.at(-1) : next[0]) ?? from);
            return;
        }
        const next = Math.min(Date.parse(today), Math.max(Date.parse(start), Date.parse(from) + move * DAY_MS));
        setHover(isoDay(next));
    };
    const on = <T extends DailyPrice>(line: T[]) => hover ? line.find(point => point.date === hover) : undefined;
    const tcgOn = graded ? undefined : on(tcgLine), ebayOn = on(ebayLine), oursOn = on(oursLine), fixedOn = on(typeLines.fixed), auctionOn = on(typeLines.auction);
    const dotsOn = shownDots.filter(dot => dot.sale.soldOn === hover);
    const soldOn = allDays.find(day => day.date === hover)?.sales ?? 0;
    const soldText = noVolume ? "Sales volume unavailable"
        : !graded && hover && ebayStart && hover < ebayStart ? `No eBay price yet. History starts ${dayLabel(ebayStart)}`
        : graded && hover && hover < sourceStart ? `The eBay line starts ${dayLabel(sourceStart)}`
        : !soldOn ? "No new sales recorded"
        : `${soldOn} sold ${specific ? `as ${what}` : "raw, every condition"}`;
    const behind = (point: LinePoint) => point.latest ? `last ${point.count.toLocaleString("en-US")} sales` : `${point.count.toLocaleString("en-US")} ${point.count === 1 ? "sale" : "sales"}${point.window ? ` over ${point.window} days` : " so far"}`;
    const ebayBasis = ebayOn && `${specific || ebayOn.date === today ? "Weighted median" : "Rolling median"} · ${behind(ebayOn)}`;
    const reading = hover && [`${dayLabel(hover)}, ${what}`, ...comparing
        ? [fixedOn && `Buy It Now ${chartMoney(fixedOn.price)}, ${behind(fixedOn)}`, auctionOn && `Auction ${chartMoney(auctionOn.price)}, ${behind(auctionOn)}`, ...dotsOn.map(dot => `${KIND_NAMES[dot.kind]} ${chartMoney(dot.sale.price)}, one sale`)]
        : [oursOn && `Pokescout ${chartMoney(oursOn.price)}, ${basisText(oursOn, dayLabel, "", graded)}`,
            ebayOn && `eBay ${chartMoney(ebayOn.price)}, ${ebayBasis}`, tcgOn && `${tcgName} ${chartMoney(tcgOn.price)}`, soldText]].filter(Boolean).join(". ");
    // A screen reader moves through the days like a slider and hears each day's reading.
    const slider = (value.pokescout || comparing) && { role: "slider", "aria-label": `${what} prices by day, since ${dayLabel(start)}`, "aria-valuemin": 0, "aria-valuemax": spanDays,
        "aria-valuenow": Math.round((Date.parse(hover ?? today) - Date.parse(start)) / DAY_MS), "aria-valuetext": reading || "Use the arrow keys to read each day",
        onFocus: () => setHover(day => day ?? readable?.at(-1) ?? today) };
    // A price beyond the scale is drawn at its edge, so an arrow says the line really ends further out.
    // Every line is named at its right end with its latest price, so no line needs a key or is told apart by color alone.
    const ends = spreadLabels(series.map(({ id, name, line }) => ({ id, name, price: line.at(-1)!.price, y: y(line.at(-1)!.price) })), 34, pad.top + 8, pad.top + plotH - 8);

    // A phone's one line of names and prices. A kind of sale shown as dots has a price only on a day one sold.
    const dotPrice = (id: string) => dotsOn.find(dot => (dot.kind === "fixed" ? "ebay" : "auction") === id)?.sale.price;
    const named = comparing ? [{ id: "ebay", name: "Buy It Now", line: typeLines.fixed }, { id: "auction", name: "Auction", line: typeLines.auction }]
        : [{ id: "pokescout", name: "Pokescout", line: oursLine }, { id: "ebay", name: "eBay", line: ebayLine }, { id: "tcgplayer", name: "TCGplayer", line: graded ? [] : tcgLine }].filter(item => item.line.length);
    const readout = phone && <p className={styles.readout} aria-hidden={slider ? true : undefined}>{named.map(({ id, name, line }) => {
        const price = (hover ? on<DailyPrice>(line) : line.at(-1))?.price ?? dotPrice(id);
        return <span key={id} className={styles.lineName} data-line={id}>{name} <b>{price === undefined ? hover ? "none" : "" : dollars(price)}</b></span>;
    })}</p>;

    return <figure className={styles.graph}>
        {head}
        {readout}
        <div ref={graphRef} className={styles.graphBox} style={{ minHeight: phone ? PHONE_CHART : 240 }}>
            {/* Drawn only once its width is known, so it never paints at a guessed size first. */}
            {width > 0 && <svg key={comparing ? "kinds" : "all"} viewBox={`0 0 ${W} ${H}`} width="100%" role="img" tabIndex={0} aria-label={`${what} prices since ${dayLabel(start)}. Use the arrow keys to read each day.`} {...slider}
                onPointerMove={follow} onPointerDown={follow} onPointerCancel={() => setHover(null)} onPointerLeave={event => { if (event.pointerType === "mouse") setHover(null); }} onKeyDown={step} onBlur={() => setHover(null)}>
                {ticks.map(tick => <g key={tick}><line className={styles.grid} x1={pad.left} x2={W - pad.right} y1={y(tick)} y2={y(tick)} />
                    <text className={styles.axis} x={pad.left - 8} y={y(tick) + 4} textAnchor="end">{axisMoney(tick)}</text></g>)}
                {series.map(item => item.line.length > 1 && <polyline key={item.id} className={item.look} data-quiet={quiet(item.id === "auction" ? "auction" : "fixed")} points={path(item.line)} />)}
                {!comparing && ebayLine.length === 1 && <circle fill="var(--foil-gold)" cx={x(ebayLine[0]!.date)} cy={y(ebayLine[0]!.price)} r={4} />}
                {single && <circle className={styles.pokescoutPoint} cx={x(single.date)} cy={y(single.price)} r={4} />}
                {placed.map((dot, index) => <circle key={index} className={styles.saleDot} data-kind={dot.kind} data-quiet={quiet(dot.kind)} cx={dot.x} cy={dot.y} r={5.5} />)}
                {placed.map((dot, index) => dot.label && <text key={index} className={styles.dotLabel} data-kind={dot.kind} x={dot.label.x} y={dot.label.y} textAnchor={dot.label.anchor}>{dot.label.text}</text>)}
                {!phone && ends.map(end => <text key={end.id} className={styles.lineName} data-line={end.id} y={end.y - 3}><tspan x={W - pad.right + 8}>{end.name}</tspan><tspan x={W - pad.right + 8} dy={15}>{end.price > yMax ? "↑ " : end.price < yMin ? "↓ " : ""}{dollars(end.price)}</tspan></text>)}
                {hover && <line className={styles.guide} x1={x(hover)} x2={x(hover)} y1={pad.top} y2={pad.top + plotH} />}
                {hover && series.map(item => {
                    const point = on(item.line);
                    return point && <circle key={item.id + hover} className={styles.lineName} data-line={item.id} data-day-point=""
                        cx={x(hover)} cy={y(point.price)} r={4.5} />;
                })}
                {dates.map((date, index) => <text key={date} className={styles.axis} x={x(date)} y={H - 6} textAnchor={dates.length === 1 ? "middle" : index === 0 ? "start" : index === dates.length - 1 ? "end" : "middle"}>{tickLabel(date)}</text>)}
            </svg>}
            {hover && compactTip && <div ref={bubble} className={styles.dayPopup} data-side="above"
                style={{ "--day": `${x(hover) / W * 100}%` } as React.CSSProperties} role={slider ? undefined : "status"} aria-hidden={slider ? true : undefined}>
                <strong>{dayLabel(hover)}</strong>
                {named.map(({ id, name, line }) => {
                    const point = on<DailyPrice>(line);
                    return point && <span key={id} className={styles.lineName} data-line={id}>{name}<b>{chartMoney(point.price)}</b></span>;
                })}
                {!named.some(({ line }) => on<DailyPrice>(line)) && <span>No price recorded</span>}
            </div>}
            {hover && !compactTip && <div className={styles.tip} style={{ "--day": `${x(hover) / W * 100}%` } as React.CSSProperties} role={slider ? undefined : "status"} aria-hidden={slider ? true : undefined}
                data-side={x(hover) > pad.left + plotW / 2 ? "left" : "right"}>
                <strong>{dayLabel(hover)} · {what}</strong>
                {comparing ? <>
                    {fixedOn && <span><i className={styles.keyEbay} /><b>Buy It Now {chartMoney(fixedOn.price)}</b><small>{behind(fixedOn)}</small></span>}
                    {auctionOn && <span><i className={styles.keyAuction} /><b>Auction {chartMoney(auctionOn.price)}</b><small>{behind(auctionOn)}</small></span>}
                    {dotsOn.map((dot, index) => <span key={index}><i className={styles.keyDot} data-kind={dot.kind} /><b>{KIND_NAMES[dot.kind]} {chartMoney(dot.sale.price)}</b><small>one sale</small></span>)}
                </> : <>
                    {oursOn && <span><i className={styles.keyPokescout} /><b>Pokescout {chartMoney(oursOn.price)}</b><small>{basisText(oursOn, dayLabel, "", graded)}</small></span>}
                    {ebayOn && <span><i className={styles.keyEbay} />eBay {chartMoney(ebayOn.price)} <small>{ebayBasis}</small></span>}
                    {tcgOn && <span><i className={styles.keyLine} />{tcgName} {chartMoney(tcgOn.price)}</span>}
                    <span><i />{soldText}</span>
                </>}
            </div>}
            <p className={styles.tipHint} data-hidden={hover && !phone ? true : undefined}>{hover && phone ? soldText : "Touch the chart to read a day."}</p>
        </div>
        {!comparing && !graded && histories === "failed" && <p className={styles.graphNote}>TCGplayer's price history couldn't load.</p>}
        {foot}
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
    // Raw cards open on 30 days of history. Keep sparse slabs on a range with sales.
    if (value.target.kind === "raw") return 30;
    const ages = value.sales.filter(sale => sale.counted).map(sale => (Date.parse(centralDay(value.checkedAt)) - Date.parse(sale.soldOn)) / DAY_MS).sort((a, b) => a - b);
    const need = ages.length >= 3 ? ages[Math.floor(ages.length * 0.8)]! : ages.at(-1) ?? 0;
    return RANGES.find(days => days >= need) ?? 365;
}

const daysFrom = (start: string, today: string) => Array.from({ length: Math.max(0, Math.round((Date.parse(today) - Date.parse(start)) / DAY_MS) + 1) }, (_, day) => isoDay(Date.parse(start) + day * DAY_MS));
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
    // Whole cents at least, so no two lines carry the same label on a cheap card.
    const raw = Math.max((max - min) / 3 || 1, 0.01), power = 10 ** Math.floor(Math.log10(raw));
    const step = (power < 0.1 ? [1, 2, 5, 10] : [1, 2, 2.5, 5, 10]).map(factor => factor * power).find(candidate => candidate >= raw)!;
    const low = Math.floor(min / step) * step, high = Math.ceil(max / step) * step;
    const ticks: number[] = [];
    for (let tick = low; tick <= high + step / 2; tick += step) ticks.push(Math.round(tick * 100) / 100);
    return [low, high, ticks];
}

/** Every sale the eBay list can show: the ones behind the eBay price or our own, then the card's other real sales. */
function salesListed(value: CardValue) {
    const ours = new Set(salesBehind(value.target, salesToPrice(value.sales), value.checkedAt.slice(0, 10)).used);
    const counted = value.sales.filter(sale => sale.counted || ours.has(sale)), listed = new Set(counted);
    const also = new Set(value.otherSaleIds), others = value.sales.filter(sale => !listed.has(sale) && also.has(sale.id));
    const every = [...counted, ...others];
    return { counted, others, every, kinds: salesByType(every) };
}
type SalesByKind = Record<SaleKind, CheckedSale[]>;
/** A kind this card has no sales of can't be shown alone, so every sale shows until one has some again. */
const shownFilter = (filter: SaleFilter, kinds: SalesByKind): SaleFilter => filter !== "all" && kinds[filter].length ? filter : "all";
function SaleSwitch({ label, shown, kinds, counts, onFilter }: { label: string; shown: SaleFilter; kinds: SalesByKind; counts: number; onFilter: (filter: SaleFilter) => void }) {
    return <div className={styles.views} role="group" aria-label={label}>{SALE_FILTERS.map(([key, name]) => {
        const count = key === "all" ? counts : kinds[key].length;
        return <button key={key} type="button" aria-pressed={shown === key} disabled={count === 0} onClick={() => onFilter(key)}>
            {name} <span className={styles.filterCount}>{count.toLocaleString("en-US")}</span></button>;
    })}</div>;
}

/** Sales shown at first in each part of the list, and added by each "Show more". */
const FIRST_SALES = 20, MORE_SALES = 40;
interface OlderSales { load: () => void; loading: boolean; failed: boolean }
/** The two sources, eBay sales then TCGplayer, as two tabs. */
function Sources({ activity, value, tcgplayer: settled, tcgSales, filter, onFilter, onChart, older }: {
    activity: ReactNode; value: CardValue; tcgplayer: Prices | null; tcgSales: ConditionSales[] | "loading" | null; filter: SaleFilter; onFilter: (filter: SaleFilter) => void; onChart: () => void; older: OlderSales;
}) {
    const id = useId();
    const graded = value.target.kind === "graded";
    const [tab, setTab] = useState<"tcgplayer" | "ebay">("ebay");
    const { counted, others, kinds, every } = salesListed(value), countedKinds = salesByType(counted), shown = shownFilter(filter, kinds);
    const only = (sales: CheckedSale[]) => shown === "all" ? sales : salesByType(sales)[shown];
    const setting = only(counted), rest = only(others), listed = setting.length + rest.length;
    const oldest = [...setting, ...rest].map(sale => sale.soldOn).sort()[0];
    const any = value.target.kind === "raw" && value.target.condition === "any";
    // Until TCGplayer's prices are settled, the conditions show with their prices still on the way.
    const tcgplayer = settled ?? value.tcgplayer;
    const wrong = settled ? wrongPrices(settled, value.conditions) : [];
    const asOf = tcgplayer.map(row => row.asOf).filter(Boolean).sort().at(-1);
    // eBay's data leaves out how some copies sold. They count under All, so the switch's numbers need a word.
    const untold = every.length - kinds.fixed.length - kinds.auction.length;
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
            <div className={styles.sourceBody}>{activity}{graded ? <p className={styles.sourceNote}>TCGplayer doesn't price graded cards.</p> : <>
                {tcgplayer.length ? <>
                    <p className={styles.sourceNote} role="status">{tcgSales === "loading" ? "Loading sale totals…" : tcgSales ? "Market price, then sale totals. TCGplayer's individual sales aren't available." : "Sale totals aren't available for this card right now."}</p>
                    <ul className={styles.sales}>{tcgplayer.map(row => <li key={row.condition} className={`${styles.sale} ${styles.conditionRow}`} data-totals={tcgSales !== null || undefined} data-current={value.target.kind === "raw" && row.condition === value.target.condition || undefined}>
                        <span className={styles.conditionName}>{CONDITION_NAMES[row.condition]}{wrong.includes(row.condition) && <small>Looks wrong</small>}</span>
                        {settled ? <span className={styles.salePrice}>{money(row.price)}</span> : <span className={`${styles.salePrice} ${styles.totalWait}`} aria-hidden="true" />}
                        {tcgSales === "loading" ? [7, 30].map(days => <span key={days} className={styles.totalWait} aria-hidden="true" />)
                            : tcgSales?.find(item => item.condition === row.condition)?.windows.map(window => <SaleTotal key={window.days} window={window} />)}
                    </li>)}</ul></>
                    : <p className={styles.sourceNote}>TCGplayer has no prices for this printing.</p>}
            </>}</div>
        </section>
        <section id={`${id}-ebay-panel`} className={styles.source} data-source="ebay" hidden={tab !== "ebay"} role="tabpanel" aria-labelledby={`${id}-ebay-tab`}>
            <div className={styles.sourceHead}><h4>eBay sold listings</h4><p className={styles.sourceNote}>{listed.toLocaleString("en-US")} {shown === "all" ? "" : shown === "auction" ? "auction " : "Buy It Now "}{listed === 1 ? "sale" : "sales"} of this card{oldest && ` · back to ${dayLabel(oldest)}`}</p></div>
            <div className={styles.sourceBody}>
            {kinds.fixed.length + kinds.auction.length > 0 && <div className={styles.filterRow}>
                <SaleSwitch label="Sales to show" shown={shown} kinds={kinds} counts={every.length} onFilter={onFilter} />
                {!any && countedKinds.fixed.length > 0 && countedKinds.auction.length > 0 && <button type="button" className={styles.more} data-to-chart onClick={onChart}>See on the chart</button>}
            </div>}
            <p className={styles.sourceNote}>Newest first. Shipping isn't included.{shown === "all" && untold > 0 && untold < every.length && ` ${untold.toLocaleString("en-US")} ${untold === 1 ? "doesn't" : "don't"} say how ${untold === 1 ? "it" : "they"} sold.`}</p>
            {setting.length > 0 && <SaleList key={`${targetKey(value.target)}:${shown}:set`} title="Sales behind these prices" sales={setting} />}
            {rest.length > 0 && <SaleList key={`${targetKey(value.target)}:${shown}:more`} title="More sales of this card" sales={rest}
                note={graded || any ? "Older sales and sellers abroad. They don't change these prices." : "In any condition, to compare with. They don't change these prices."} />}
            {value.salesCoverage?.older && <div className={styles.older}>
                <button type="button" className={styles.olderButton} disabled={older.loading} onClick={older.load}>{older.loading ? "Loading older sales…" : "Load older sales"}</button>
                <span className={styles.sourceNote} role="status">{older.failed ? "No older sales came in. Try again later." : ""}</span>
            </div>}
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

/** One part of the eBay list: its first sales, then more at a time. */
function SaleList({ title, note, sales }: { title: string; note?: string; sales: CheckedSale[] }) {
    const [most, setMost] = useState(FIRST_SALES);
    const id = useId(), left = sales.length - most;
    return <section className={styles.saleGroup} aria-labelledby={id}>
        <h5 id={id}>{title} <span className={styles.filterCount}>{sales.length.toLocaleString("en-US")}</span></h5>
        {note && <p className={styles.sourceNote}>{note}</p>}
        <ul className={styles.sales}>{sales.slice(0, most).map(sale => <Sale key={sale.id} sale={sale} />)}</ul>
        {left > 0 && <button type="button" className={styles.more} onClick={() => setMost(most + MORE_SALES)}>Show {Math.min(MORE_SALES, left)} more</button>}
    </section>;
}

function conditionText(sale: CheckedSale) {
    if (!sale.condition) return null;
    if (sale.condition === "unknown") return "Condition not stated";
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
