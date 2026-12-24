import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { bestCards, cardFlips, profitableCards, type FlipMarket, type FlipSettings } from "../../../../shared/calculators/market.ts";
import { isNewQuery, NEW_QUERY, POPULAR_QUERY } from "../../../../shared/flips.ts";
import { entryState, pushEntry } from "../../back.ts";
import { closeKeyboard } from "../../keyboard.ts";
import { FlipCardView } from "./FlipCardView.tsx";
import { FilterSheet, FilterStrip } from "./FlipFilters.tsx";
import { FlipProgress } from "./FlipProgress.tsx";
import { Checked, FlipResults, More, NewFlips, type Continue } from "./FlipResults.tsx";
import { Icon } from "./parts.tsx";
import { loadFlipProgress, loadFlips, type LoadOptions } from "./load.ts";
import { readSettings, saveSettings } from "./settings.ts";
import styles from "./Flips.module.css";

const SETS = [
    { name: "Delta Reign", query: "Delta Reign", art: ["me6-136", "me6-138", "me6-117"] },
    { name: "30th Celebration", query: "30th Celebration", art: ["me55-154", "me55-152", "me55-149"] },
    { name: "Classic Collection", query: "30th Celebration: Classic Collection", art: ["me55c-203", "me55c-4", "me55c-58"] },
    { name: "McDonald's 2026", query: "McDonald's Collection 2026", art: ["mcd26-9", "mcd26-4", "mcd26-3"] },
];

interface Place { query: string; card: string | null }
function placeInUrl(): Place {
    const params = new URLSearchParams(window.location.search);
    return params.get("view") === "flip" ? { query: params.get("q") ?? "", card: params.get("card") } : { query: "", card: null };
}
function urlFor({ query, card }: Place): string {
    const url = new URL(window.location.href);
    url.searchParams.set("view", "flip");
    if (query) url.searchParams.set("q", query); else url.searchParams.delete("q");
    if (card) url.searchParams.set("card", card); else url.searchParams.delete("card");
    return url.pathname + url.search + url.hash;
}

type Load = { state: "loading" } | { state: "error" } | { state: "ready"; market: FlipMarket };

export function FlipPage({ load = loadFlips }: {
    load?: (query: string, signal: AbortSignal, options?: LoadOptions) => Promise<FlipMarket>;
}) {
    const [place, setPlace] = useState(placeInUrl);
    const [text, setText] = useState(place.query);
    const [result, setResult] = useState<Load>({ state: "loading" });
    const [live, setLive] = useState<FlipMarket | null>(null);
    const [attempt, setAttempt] = useState(0);
    const again = useRef(false);
    const stop = useRef<AbortController | null>(null);
    const [pricing, setPricing] = useState<Continue["pricing"]>("idle"), pricingMore = useRef<AbortController | null>(null);
    const [settings, setSettings] = useState<FlipSettings>(readSettings);
    const [filtersOpen, setFiltersOpen] = useState(false);
    const page = useRef<HTMLDivElement>(null);
    const opened = useRef<{ card: string; scrollY: number } | null>(null);

    useEffect(() => {
        if (!place.query) return;
        const controller = new AbortController(), fresh = again.current;
        again.current = false;
        stop.current = controller;
        setResult({ state: "loading" });
        setLive(null);
        setPricing("idle");
        const poll = window.setInterval(() => {
            if (controller.signal.aborted || load !== loadFlips) return;
            loadFlipProgress(place.query, settings, controller.signal).then(market => { if (!controller.signal.aborted) setLive(market); }, () => {});
        }, 700);
        load(place.query, controller.signal, { ...(fresh ? { fresh } : {}), settings }).then(
            market => { if (!controller.signal.aborted) { setResult({ state: "ready", market }); setLive(market); } },
            () => { if (!controller.signal.aborted) setResult({ state: "error" }); });
        return () => { controller.abort(); pricingMore.current?.abort(); window.clearInterval(poll); };
    }, [place.query, attempt, load, settings]);
    function searchAgain() {
        again.current = true;
        setAttempt(n => n + 1);
    }
    function halt() {
        stop.current?.abort();
        setResult(current => current.state === "loading" ? { state: "ready", market: live ?? { label: place.query, cards: [] } } : current);
    }
    function priceMore() {
        const controller = pricingMore.current = new AbortController();
        setPricing("loading");
        load(place.query, controller.signal, { more: true, settings }).then(
            market => { if (!controller.signal.aborted) { setResult({ state: "ready", market }); setPricing("idle"); } },
            () => { if (!controller.signal.aborted) setPricing("error"); });
    }
    const carryOn: Continue = { onAgain: searchAgain, onMore: priceMore, pricing };

    const [fresh, setFresh] = useState<FlipMarket | null>(null), atStart = !place.query;
    useEffect(() => {
        if (!atStart) return;
        const controller = new AbortController();
        load(NEW_QUERY, controller.signal, { settings }).then(market => { if (!controller.signal.aborted) setFresh(market); }, () => {});
        return () => controller.abort();
    }, [atStart, load, settings]);
    const freshEntries = useMemo(() => fresh?.cards.map(card => cardFlips(card, settings)) ?? [], [fresh, settings]);

    const show = useCallback((next: Place) => { setPlace(next); setText(next.query); }, []);
    useEffect(() => {
        const back = () => {
            const next = placeInUrl(), from = opened.current;
            show(next);
            if (next.card || !from) return;
            opened.current = null;
            requestAnimationFrame(() => {
                window.scrollTo({ top: from.scrollY });
                page.current?.querySelector<HTMLElement>(`button[data-card="${CSS.escape(from.card)}"]`)?.focus({ preventScroll: true });
            });
        };
        window.addEventListener("popstate", back);
        return () => window.removeEventListener("popstate", back);
    }, [show]);
    function go(next: Place) {
        pushEntry(urlFor(next), { view: "flip" });
        show(next);
        window.scrollTo({ top: 0 });
    }
    function search(query: string) {
        const clean = query.trim();
        if (!clean) return;
        closeKeyboard();
        opened.current = null;
        if (clean === place.query && !place.card) searchAgain(); else go({ query: clean, card: null });
    }
    function openCard(card: string, query = place.query) {
        opened.current = { card, scrollY: window.scrollY };
        go({ query, card });
        requestAnimationFrame(() => page.current?.querySelector<HTMLElement>("h1")?.focus({ preventScroll: true }));
    }
    function closeCard() {
        if (opened.current) { window.history.back(); return; }
        const next = { query: place.query, card: null };
        window.history.replaceState(entryState(), "", urlFor(next));
        show(next);
    }
    function apply(next: FlipSettings) {
        setSettings(next);
        saveSettings(next);
        setFiltersOpen(false);
        if (place.query) { again.current = true; setAttempt(n => n + 1); }
    }

    const market = place.query && result.state === "ready" ? result.market : result.state === "loading" ? live : null;
    const shown = market ? { ...market, cards: profitableCards(market.cards, settings) } : null;
    const entries = useMemo(() => shown?.cards.map(card => cardFlips(card, settings)) ?? [], [shown, settings]);
    const flips = bestCards(entries);
    const single = entries.length === 1 && !isNewQuery(place.query) ? entries[0] : null;
    const card = single ?? (place.card ? entries.find(entry => entry.card.id === place.card) : undefined);
    const streaming = result.state === "loading";

    const box = <form className={styles.search} role="search" onSubmit={(event: FormEvent) => { event.preventDefault(); search(text); }}>
        <Icon name="search" size={22} />
        <input type="search" value={text} onChange={event => setText(event.target.value)} placeholder="Set or card name" aria-label="Set or card name" autoComplete="off" enterKeyHint="search" maxLength={200} />
        <button type="submit" className={styles.primary} aria-disabled={!text.trim()}>Find flips</button>
    </form>;
    const filters = <><FilterStrip settings={settings} onOpen={() => setFiltersOpen(true)} /><FilterSheet open={filtersOpen} settings={settings} onClose={() => setFiltersOpen(false)} onApply={apply} /></>;

    return <div ref={page} className={styles.page}>
        {(atStart ? fresh : market)?.sample && <p className={styles.sample}><b>Sample prices.</b> Real eBay listings aren't connected yet.</p>}
        {market?.partial && <p className={styles.sample}><b>Some cards are missing.</b> This search stopped early. Search again in a few minutes.</p>}
        {!place.query ? <>
            <section className={styles.intro}>
                <h1>Buy it now.<br />Resell it for <span className={styles.gain}>more.</span></h1>
                <p className={styles.lead}>See what to buy on eBay today, what it should resell for, and the most to pay. Start with the cards that sell most often, or pick a set or card.</p>
                <button type="button" className={`${styles.primary} ${styles.start}`} onClick={() => search(POPULAR_QUERY)}>Check fast-selling cards</button>
                {box}
                {filters}
            </section>
            {fresh?.watch && <NewFlips entries={freshEntries} watch={fresh.watch} onOpen={card => openCard(card, NEW_QUERY)} />}
            <h3>Or start with a set</h3>
            <ul className={styles.sets}>{SETS.map(({ name, query, art }) => <li key={name}><button type="button" onClick={() => search(query)}>
                <span className={styles.fan} aria-hidden="true">{art.map(id => <img key={id} src={`/favorites/${id}.png`} alt="" decoding="async" />)}</span>
                <b>{name}</b>
            </button></li>)}</ul>
        </> : <>
            {(!card || single) && <>{box}{filters}</>}
            {streaming && <FlipProgress market={live} onStop={halt} />}
            {streaming && !flips.length && <div className={styles.loading} role="status"><p>Checking copies under your max buy. Verified flips appear as they pass.</p></div>}
            {result.state === "error" && <div className={styles.empty} role="alert">
                <h1>Flips didn't load</h1><p className={styles.lead}>Check your connection and try again.</p>
                <button type="button" className={styles.primary} onClick={() => setAttempt(n => n + 1)}>Try again</button>
            </div>}
            {shown && !entries.length && !streaming && (isNewQuery(place.query) ? <div className={styles.empty}>
                <h1>No new flips yet</h1><p className={styles.lead}>Fast-selling cards are checked for new listings through the day.</p>
            </div> : shown.cards.length === 0 && market?.cards.length === 0 && !market.coverage ? <div className={styles.empty}>
                <h1>Nothing found for “{shown.label}”</h1><p className={styles.lead}>{shown.sample ? "The samples cover Delta Reign, 30th Celebration, its Classic Collection and McDonald's 2026." : shown.label === "popular cards" ? "The list of fast-selling cards updates once a day. Until then, search a set or card." : "Check the spelling, or search the set's name."}</p>
            </div> : null)}
            {shown && single && flips.length > 0 && <div className={styles.single}><Checked market={shown} onAgain={searchAgain} /><More coverage={shown.coverage} {...carryOn} /></div>}
            {shown && (flips.length > 0 || streaming && entries.length > 0) && (card && card.best
                ? <FlipCardView key={card.card.id} entry={card} settings={settings} backLabel={single ? undefined : shown.label === "popular cards" || isNewQuery(place.query) ? "All flips" : `${shown.label} flips`} onBack={closeCard} onGoals={() => setFiltersOpen(true)} />
                : <FlipResults market={shown} entries={entries} settings={settings} onGoals={() => setFiltersOpen(true)} onOpen={openCard} {...carryOn} />)}
            {shown && !streaming && entries.length === 0 && (market?.cards.length || market?.coverage) ? <FlipResults market={{ ...shown, cards: market?.cards ?? [] }} entries={(market?.cards ?? []).map(card => cardFlips(card, settings))} settings={settings} onGoals={() => setFiltersOpen(true)} onOpen={() => {}} {...carryOn} /> : null}
            {shown?.next && !place.card && <button type="button" className={`${styles.secondary} ${styles.next}`} onClick={() => search(shown.next!)}>Check more fast-selling cards</button>}
        </>}
    </div>;
}
