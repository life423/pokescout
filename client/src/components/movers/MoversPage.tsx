import { useCallback, useEffect, useRef, useState } from "react";
import { entryState, pushEntry } from "../../back.ts";
import type { MoverDirection, MoverRow, MoversResponse, MoverWindow } from "../../../../shared/movers/types.ts";
import { fetchMovers, type MoversQuery } from "./api.ts";
import { CHANGE_LABELS, cardName, detailText, dollarMoves, dollars, listEndText, money, percent, ruleText, salesFor, sinceText, sparkPoints, updatedText, WINDOW_LABELS } from "./format.ts";
import { CardDetails } from "./CardDetails.tsx";
import { Picker } from "./Picker.tsx";
import { FLOORS, loadQuery, saveQuery } from "./settings.ts";
import { Thumb } from "./Thumb.tsx";
import styles from "./MoversPage.module.css";

const WINDOWS: MoverWindow[] = ["24h", "7d", "30d"];
const UP_ARROW = "M6 2l5 8H1z", DOWN_ARROW = "M6 10L1 2h10z";

type Load = { state: "loading" } | { state: "error" } | { state: "ready"; data: MoversResponse };

function Arrow({ direction, size = 12 }: { direction: MoverDirection; size?: number }) {
    return <svg aria-hidden="true" width={size} height={size} viewBox="0 0 12 12"><path d={direction === "up" ? UP_ARROW : DOWN_ARROW} fill="currentColor" /></svg>;
}
function Chevron() {
    return <svg aria-hidden="true" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6" /></svg>;
}
/** The section mark: a trend line in the list's direction color. */
function Mark({ direction }: { direction: MoverDirection }) {
    return <span className={styles.mark} aria-hidden="true">
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
            {direction === "up" ? <><path d="m3 17 6-6 4 4 8-8" /><path d="M14 7h7v7" /></> : <><path d="m3 7 6 6 4-4 8 8" /><path d="M14 17h7v-7" /></>}
        </svg>
    </span>;
}
const DIRECTIONS = [{ value: "up" as const, label: "Gainers" }, { value: "down" as const, label: "Losers" }];
const WINDOW_OPTIONS = WINDOWS.map(value => ({ value, label: WINDOW_LABELS[value] }));
const FLOOR_OPTIONS = FLOORS.map(value => ({ value, label: `$${value} and up` }));

/** The card's key in the address bar: ?view=movers&card=42382-unlimited-holofoil */
export const cardKey = (row: MoverRow) => `${row.tcgplayerId}-${row.printing.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}`;
const cardInUrl = () => new URLSearchParams(window.location.search).get("card");
function urlWith(card: string | null): string {
    const params = new URLSearchParams(window.location.search);
    if (card) { params.set("view", "movers"); params.set("card", card); } else params.delete("card");
    const query = params.toString();
    return window.location.pathname + (query ? "?" + query : "") + window.location.hash;
}

function Spark({ values, className }: { values?: number[]; className: string }) {
    const points = sparkPoints(values);
    if (!points) return <span className={className} aria-hidden="true" />;
    return <svg className={className} viewBox="0 0 100 30" preserveAspectRatio="none" aria-hidden="true">
        <polyline points={points} fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
    </svg>;
}

export function MoversPage({ onCheckValue, onFindCard, load = fetchMovers }: {
    /** Opens Check value on a row's card. The details stay open behind it, for Back. */
    onCheckValue: (row: MoverRow) => void;
    /** Starts a Find search for a row's card. Only the "Buy on eBay" action calls it. */
    onFindCard?: (row: MoverRow) => void;
    /** Injectable for tests and screenshots. */
    load?: (query: MoversQuery, signal?: AbortSignal) => Promise<MoversResponse>;
}) {
    // Back returns to the list this entry was showing; a new visit opens the last list chosen.
    const [first] = useState(() => entryState().movers ?? loadQuery());
    const [direction, setDirection] = useState(first.direction);
    const [period, setPeriod] = useState(first.window);
    const [minPrice, setMinPrice] = useState(first.minPrice);
    const [showAll, setShowAll] = useState(false);
    const [attempt, setAttempt] = useState(0);
    const [result, setResult] = useState<Load>({ state: "loading" });
    /** The card opened in the list: its key, kept in the address bar so Back closes it and a link opens it. */
    const [openKey, setOpenKey] = useState<string | null>(cardInUrl);
    const pushed = useRef(false);
    /** A link's card is scrolled into view once, when the list first shows it. */
    const scrolled = useRef(false);

    // The page remembers its list, so Back from Check value returns to the one the card was opened in.
    useEffect(() => {
        const movers: MoversQuery = { window: period, direction, minPrice };
        window.history.replaceState({ ...entryState(), movers }, "");
        saveQuery(movers);
    }, [period, direction, minPrice]);
    useEffect(() => {
        const controller = new AbortController();
        setResult({ state: "loading" });
        setShowAll(false);
        load({ window: period, direction, minPrice }, controller.signal).then(
            data => { if (!controller.signal.aborted) setResult({ state: "ready", data }); },
            () => { if (!controller.signal.aborted) setResult({ state: "error" }); });
        return () => controller.abort();
    }, [period, direction, minPrice, attempt, load]);

    useEffect(() => {
        const back = () => { pushed.current = false; setOpenKey(cardInUrl()); };
        window.addEventListener("popstate", back);
        return () => window.removeEventListener("popstate", back);
    }, []);

    const data = result.state === "ready" ? result.data : null;
    const rows = data?.rows ?? [];
    const shown = rows.slice(0, showAll ? 100 : 50);
    const openIndex = openKey ? rows.findIndex(row => cardKey(row) === openKey) : -1;
    // A card opened past No. 50 (from a link or the dollar panel) shows the longer list.
    useEffect(() => { if (openIndex >= 50 && !showAll) setShowAll(true); }, [openIndex, showAll]);
    useEffect(() => {
        if (openIndex < 0 || openIndex >= shown.length || scrolled.current) return;
        scrolled.current = true;
        requestAnimationFrame(() => document.querySelector(`[data-card="${openKey}"]`)?.scrollIntoView({ block: "center" }));
    }, [openIndex, openKey, shown.length]);
    const closeDetails = useCallback(() => {
        const key = openKey;
        if (pushed.current) { pushed.current = false; window.history.back(); }
        else window.history.replaceState(window.history.state, "", urlWith(null));
        setOpenKey(null);
        requestAnimationFrame(() => document.querySelector<HTMLElement>(`[data-card="${key}"]`)?.focus());
    }, [openKey]);
    /** Tapping a row opens it under the row; tapping the open row again closes it. One open at a time. */
    const toggle = (row: MoverRow, fromRail = false) => {
        const key = cardKey(row);
        if (key === openKey) { closeDetails(); return; }
        if (openKey) window.history.replaceState(window.history.state, "", urlWith(key));
        else { pushEntry(urlWith(key)); pushed.current = true; }
        setOpenKey(key);
        if (fromRail) requestAnimationFrame(() => document.querySelector(`[data-card="${key}"]`)?.scrollIntoView({ block: "start", behavior: "smooth" }));
    };
    const change = CHANGE_LABELS[period];
    const title = direction === "up" ? "Biggest gainers" : "Biggest losers";
    /** Gainers or losers: always in view, at every width. */
    const directionTabs = <div className={styles.segment} role="group" aria-label="Direction">
        {DIRECTIONS.map(({ value, label }) => <button key={value} type="button" data-direction={value} aria-pressed={direction === value} onClick={() => setDirection(value)}>
            <Arrow direction={value} size={10} />{label}
        </button>)}
    </div>;
    const label = (row: MoverRow) => `${cardName(row)}, ${detailText(row)}: ${percent(row.changePct)}, ${money(row.previousPrice)} to ${money(row.price)}`;

    return <div className={styles.page} data-direction={direction}>
        {/* Tablet and desktop: a slim toolbar beside the title. */}
        <section className={styles.intro} data-layout="toolbar">
            <div className={styles.titles}>
                <h1 className={styles.title}><Mark direction={direction} />{title}</h1>
                <p className={styles.subtitle}>Near Mint English cards, TCGplayer market price.{data?.generatedAt && <> <span>{sinceText(data.generatedAt, period)} {updatedText(data.generatedAt)}</span></>}</p>
            </div>
            <div className={styles.controls}>
                {directionTabs}
                <div className={styles.segment} role="group" aria-label="Time period">
                    {WINDOWS.map(value => <button key={value} type="button" aria-pressed={period === value} onClick={() => setPeriod(value)}>{value === "24h" ? "24h" : WINDOW_LABELS[value]}</button>)}
                </div>
                <Picker label="Minimum price" value={minPrice} options={FLOOR_OPTIONS} onChange={setMinPrice} className={styles.picker} menuClassName={styles.menu} align="end">
                    <span className={styles.chip}>${minPrice}+<Chevron /></span>
                </Picker>
            </div>
        </section>

        {/* Phones: gainers or losers on top; the headline picks the period. */}
        <section className={styles.intro} data-layout="sentence">
            {directionTabs}
            <h1 className={styles.sentence}>
                <span className={styles.direction}>{title}</span> over{" "}
                <Picker label="Time period" value={period} options={WINDOW_OPTIONS} onChange={setPeriod} className={styles.picker} menuClassName={styles.menu}>
                    <span className={styles.inlinePick}>{WINDOW_LABELS[period]}<Chevron /></span>
                </Picker>
            </h1>
            <p className={styles.subtitle}>
                Near Mint, English, TCGplayer market price,{" "}
                <Picker label="Minimum price" value={minPrice} options={FLOOR_OPTIONS} onChange={setMinPrice} className={styles.picker} menuClassName={styles.menu}>
                    <span className={styles.inlinePick}>${minPrice} and up<Chevron /></span>
                </Picker>
            </p>
            {data?.generatedAt && <p className={styles.updated}>{sinceText(data.generatedAt, period)} {updatedText(data.generatedAt)}</p>}
        </section>

        {result.state === "loading" && <div className={styles.loading} aria-busy="true" aria-label="Loading movers">
            {[0, 1, 2, 3, 4, 5, 6, 7].map(i => <div key={i} className={styles.skeletonRow} data-top={i < 3 || undefined} />)}
        </div>}

        {result.state === "error" && <section className={styles.message} role="alert">
            <svg aria-hidden="true" className={styles.messageIconError} width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
                <path d="M12 8v5M12 16.5v.5M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z" />
            </svg>
            <h2>Movers didn't load</h2>
            <p>Check your connection and try again.</p>
            <button type="button" className={styles.primary} onClick={() => setAttempt(n => n + 1)}>Try again</button>
        </section>}

        {data && !rows.length && <section className={styles.message}>
            <svg aria-hidden="true" className={styles.messageIcon} width="56" height="56" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><path d="M3 12h4l3-6 4 12 3-6h4" /></svg>
            {data.status === "pending" ? <>
                <h2>Movers update every morning</h2>
                <p>The first list appears after the next daily price update.</p>
            </> : <>
                <h2>A quiet day for prices</h2>
                <p>No Near Mint card at {money(minPrice).replace(".00", "")} and up {direction === "up" ? "rose" : "fell"} enough in the last {WINDOW_LABELS[period]} to make the list.{period !== "7d" && " The 7-day list is ready."}</p>
                {period !== "7d" && <button type="button" className={styles.primary} onClick={() => setPeriod("7d")}>See 7-day movers</button>}
            </>}
        </section>}

        {data && rows.length > 0 && <div className={styles.layout}>
            <main className={styles.main}>
                <section className={styles.ranked} aria-label="Ranked list" data-spark={rows.some(row => row.spark?.length)}>
                    <div className={styles.rowHead} aria-hidden="true">
                        <span className={styles.rank}>#</span><span /><span>Card</span><span className={styles.colSpark}>30 days</span>
                        <span className={styles.colPrice}>Price</span><span className={styles.colPct}>{change}</span><span className={styles.colUsd}>$ change</span>
                        <span className={styles.colSales}>{period === "30d" ? "Sales, 30d" : "Sales, 7d"}</span>
                    </div>
                    <ol className={styles.list} aria-label="Top movers">
                        {shown.map((row, index) => { const key = cardKey(row), isOpen = key === openKey; return <li key={row.tcgplayerId + row.printing} data-open={isOpen || undefined}
                            onKeyDown={event => { if (isOpen && event.key === "Escape") { event.preventDefault(); closeDetails(); } }}>
                            <button type="button" className={styles.row} data-top={index < 3 ? index + 1 : undefined} data-card={key} data-selected={isOpen || undefined}
                                aria-expanded={isOpen} aria-controls={isOpen ? `mover-${key}` : undefined} onClick={() => toggle(row)} aria-label={`No. ${index + 1}. ${label(row)}`}>
                                <span className={styles.rank}>{index + 1}</span>
                                <Thumb className={styles.thumb} row={row} />
                                <span className={styles.cardText}>
                                    <strong title={cardName(row)}>{cardName(row)}</strong>
                                    <span className={styles.muted} title={detailText(row)}>{detailText(row)}</span>
                                </span>
                                <Spark values={row.spark} className={styles.colSpark} />
                                <span className={styles.colPrice}>{money(row.price)}<span className={styles.phoneUsd}> {dollars(row.changeUsd)}</span></span>
                                <strong className={styles.colPct}><Arrow direction={direction} size={10} />{percent(row.changePct)}</strong>
                                <span className={styles.colUsd}>{dollars(row.changeUsd)}</span>
                                <span className={styles.colSales}>{salesFor(row, period)}</span>
                            </button>
                            {isOpen && <CardDetails key={key} id={`mover-${key}`} row={row} listWindow={period} generatedAt={data.generatedAt} onClose={() => closeDetails()}
                                onCheckValue={onCheckValue} onBuy={onFindCard} />}
                        </li>; })}
                    </ol>
                    {!showAll && rows.length > 50 && <button type="button" className={styles.more} onClick={() => setShowAll(true)}>Show 51 to {Math.min(100, rows.length)}</button>}
                    {rows.length < 100 && rows.length === shown.length && <p className={styles.listEnd}>{listEndText(rows.length, direction, period, minPrice)}</p>}
                </section>
            </main>

            <aside className={styles.rail} aria-label="Biggest dollar moves">
                <section className={styles.railPanel}>
                    <h2>Biggest dollar moves</h2>
                    <p className={styles.muted}>Same list, ranked by dollars instead of percent.</p>
                    <ol className={styles.dollarList}>
                        {dollarMoves(rows, direction).map(row => <li key={row.tcgplayerId + row.printing}>
                            <button type="button" className={styles.dollarRow} onClick={() => toggle(row, true)} aria-label={`${cardName(row)}: ${dollars(row.changeUsd)}, now ${money(row.price)}. Show in the list`}>
                                <Thumb className={styles.dollarThumb} row={row} />
                                <span className={styles.cardText}><strong title={cardName(row)}>{cardName(row)}</strong><span className={styles.muted}>{money(row.price)}</span></span>
                                <strong className={styles.change}>{dollars(row.changeUsd)}</strong>
                            </button>
                        </li>)}
                    </ol>
                </section>
                <p className={styles.note}>{ruleText(period)} Tap a card to open its price chart and details.</p>
            </aside>
        </div>}

    </div>;
}
