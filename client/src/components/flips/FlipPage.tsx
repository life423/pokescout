import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { bestCards, cardFlips, type FlipMarket, type FlipSettings } from "../../../../shared/calculators/market.ts";
import { isNewQuery, NEW_QUERY, POPULAR_QUERY, popularBatch, type FlipProgress } from "../../../../shared/flips.ts";
import { entryState, pushEntry } from "../../back.ts";
import { calm } from "../../calm.ts";
import { closeKeyboard } from "../../keyboard.ts";
import { Drawer } from "../Drawer";
import { FlipCardView } from "./FlipCardView.tsx";
import { FlipCosts } from "./FlipCosts.tsx";
import { FlipBar } from "./FlipBar.tsx";
import { Checked, FlipResults, KeepLooking, LandedFlips, More, NewFlips, type Continue, type Hunt } from "./FlipResults.tsx";
import { Goals, Icon } from "./parts.tsx";
import { keepLooking } from "./hunt.ts";
import { loadFlips, type LoadOptions } from "./load.ts";
import { readSettings, saveSettings } from "./settings.ts";
import styles from "./Flips.module.css";

const SETS = [
    { name: "Delta Reign", query: "Delta Reign", art: ["me6-136", "me6-138", "me6-117"] },
    { name: "30th Celebration", query: "30th Celebration", art: ["me55-154", "me55-152", "me55-149"] },
    { name: "Classic Collection", query: "30th Celebration: Classic Collection", art: ["me55c-203", "me55c-4", "me55c-58"] },
    { name: "McDonald's 2026", query: "McDonald's Collection 2026", art: ["mcd26-9", "mcd26-4", "mcd26-3"] },
];

/** What's on screen lives in the address bar, so Back works and a refresh keeps it: ?view=flip&q=Delta+Reign&card=me6-117 */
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

/** `stopped`: ended on request with cards left to check, so its flips stay as they landed. Without a market, nothing had been read yet. */
type Load = { state: "loading" } | { state: "error" } | { state: "ready"; market: FlipMarket; stopped?: boolean } | { state: "stopped" };
/** A search under way, and how to end it with what it has. */
interface Run { progress: FlipProgress | null; stop: AbortController; stopping: boolean }

/** Flip a card: search a set or card, see what to buy now, what it resells for and the most to pay. */
export function FlipPage({ load = loadFlips }: {
    /** Injectable for tests. */
    load?: (query: string, signal: AbortSignal, options?: LoadOptions) => Promise<FlipMarket>;
}) {
    const [place, setPlace] = useState(placeInUrl);
    const [text, setText] = useState(place.query);
    const [result, setResult] = useState<Load>({ state: "loading" });
    const [attempt, setAttempt] = useState(0);
    /** The next load reads eBay again instead of taking the server's recent answer. */
    const again = useRef(false);
    const [run, setRun] = useState<Run | null>(null);
    const [pricing, setPricing] = useState<Continue["pricing"]>("idle"), pricingMore = useRef<AbortController | null>(null);
    const [settings, setSettings] = useState<FlipSettings>(readSettings);
    const [hunt, setHunt] = useState<Hunt>({ state: "idle" }), hunting = useRef<AbortController | null>(null);
    const [goalsOpen, setGoalsOpen] = useState(false);
    const page = useRef<HTMLDivElement>(null);
    /** Set when a card was opened from the list, so closing it goes back to the same spot. */
    const opened = useRef<{ card: string; scrollY: number } | null>(null);

    /** Loads with the bar up. An answer or a failure that comes after the page moved on is dropped. */
    const follow = useCallback((query: string, controller: AbortController, options: LoadOptions, done: (market: FlipMarket, stopped: boolean) => void, failed: (stopped: boolean) => void) => {
        const stop = new AbortController(), { signal } = controller;
        let landed = false;
        const change = (next: Partial<Run>) => { if (!signal.aborted) setRun(current => current && { ...current, ...next }); };
        setRun({ progress: null, stop, stopping: false });
        load(query, signal, { ...options, stop: stop.signal, onProgress: progress => { landed = progress.flips.length > 0; change({ progress }); } }).then(
            async market => {
                const stopped = stop.signal.aborted && Boolean(market.coverage || market.partial);
                // The finished page puts the best flip on top, which mustn't happen under someone's finger.
                if (landed && !stopped) await calm(signal);
                if (!signal.aborted) { setRun(null); done(market, stopped); }
            },
            () => { if (!signal.aborted) { setRun(null); failed(stop.signal.aborted); } });
    }, [load]);
    function stopRun() {
        if (!run) return;
        run.stop.abort();
        setRun({ ...run, stopping: true });
    }

    useEffect(() => {
        if (!place.query) return;
        const controller = new AbortController(), fresh = again.current;
        again.current = false;
        setResult({ state: "loading" });
        setPricing("idle");
        setHunt({ state: "idle" });
        follow(place.query, controller, fresh ? { fresh } : {},
            (market, stopped) => setResult({ state: "ready", market, stopped }),
            stopped => setResult({ state: stopped ? "stopped" : "error" }));
        return () => { controller.abort(); pricingMore.current?.abort(); hunting.current?.abort(); };
    }, [place.query, attempt, follow]);
    function searchAgain() {
        again.current = true;
        setAttempt(n => n + 1);
    }
    function priceMore() {
        const controller = pricingMore.current = new AbortController(), landing = result.state === "ready" && result.stopped;
        setPricing("loading");
        follow(place.query, controller, { more: true },
            (market, stopped) => { setResult({ state: "ready", market, stopped: landing && stopped }); setPricing("idle"); },
            () => setPricing("error"));
    }
    /** After Stop: the cards and copies left over, or the whole search when it had nothing to carry on from. */
    function keepChecking() {
        if (result.state === "ready" && result.market.coverage) priceMore(); else searchAgain();
    }
    /** Fast-selling cards, batch after batch, until one has a flip; that batch then opens like any search. */
    function lookOn() {
        const controller = hunting.current = new AbortController(), { signal } = controller;
        const from = hunt.next ?? (popularBatch(place.query) ?? 0) + 1;
        keepLooking({
            from, load: query => load(query, signal),
            hasFlip: market => bestCards(market.cards.map(card => cardFlips(card, settings))).length > 0,
            onSearch: done => { if (!signal.aborted) setHunt({ state: "looking", done, next: from + done }); },
        }).then(end => {
            if (signal.aborted) return;
            if (end.found !== null) go({ query: end.found, card: null });
            else setHunt({ state: end.cutShort ? "error" : end.next === null ? "finished" : "paused", next: end.next ?? undefined });
        }, () => { if (!signal.aborted) setHunt({ state: "error", next: from }); });
    }
    function stopLooking() {
        hunting.current?.abort();
        setHunt(({ next }) => ({ state: "idle", next }));
    }
    const carryOn: Continue = { onAgain: searchAgain, onMore: priceMore, pricing, hunt, onLook: lookOn, onStop: stopLooking };

    // The start page shows what the server's watch has found; without one it just isn't there.
    const [fresh, setFresh] = useState<FlipMarket | null>(null), atStart = !place.query;
    useEffect(() => {
        if (!atStart) return;
        const controller = new AbortController();
        load(NEW_QUERY, controller.signal).then(market => { if (!controller.signal.aborted) setFresh(market); }, () => {});
        return () => controller.abort();
    }, [atStart, load]);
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
        if (clean === place.query && !place.card) { if (!run) searchAgain(); } else go({ query: clean, card: null });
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

    const market = place.query && result.state === "ready" ? result.market : null, stopped = result.state === "stopped" || result.state === "ready" && Boolean(result.stopped);
    /** Flips land one by one until the search has finished; only then is there a best one. */
    const landing = Boolean(place.query) && (result.state === "loading" || stopped);
    const live = landing && run?.progress?.flips.length ? run.progress.flips : market?.cards;
    const entries = useMemo(() => live?.map(card => cardFlips(card, settings)) ?? [], [live, settings]);
    // A search that matches one card goes straight to it.
    const single = !landing && entries.length === 1 && !isNewQuery(place.query) ? entries[0] : null;
    const card = single ?? (place.card ? entries.find(entry => entry.card.id === place.card) : undefined);
    const openGoals = () => setGoalsOpen(true);

    /** The search in the box is the one the bar shows, so its button steps back. */
    const current = Boolean(run || stopped) && text.trim() === place.query;
    const box = <form className={styles.search} role="search" onSubmit={(event: FormEvent) => { event.preventDefault(); search(text); }}>
        <Icon name="search" size={22} />
        <input type="search" value={text} onChange={event => setText(event.target.value)} placeholder="Set or card name" aria-label="Set or card name" autoComplete="off" enterKeyHint="search" maxLength={200} />
        <button type="submit" className={current ? styles.secondary : styles.primary} aria-disabled={!text.trim() || Boolean(run) && current}>Find flips</button>
    </form>;

    return <div ref={page} className={styles.page}>
        {(atStart ? fresh : market)?.sample && <p className={styles.sample}><b>Sample prices.</b> Real eBay listings aren't connected yet.</p>}
        {market?.partial && !landing && <p className={styles.sample}><b>Some cards are missing.</b> This search stopped early. Search again in a few minutes.</p>}
        {!place.query ? <>
            <section className={styles.intro}>
                <h1>Buy it now.<br />Resell it for <span className={styles.gain}>more.</span></h1>
                <p className={styles.lead}>See what to buy on eBay today, what it should resell for, and the most to pay. Start with the cards that sell most often, or pick a set or card.</p>
                <button type="button" className={`${styles.primary} ${styles.start}`} onClick={() => search(POPULAR_QUERY)}>Check fast-selling cards</button>
                {box}
                <Goals settings={settings} onChange={openGoals} />
            </section>
            {fresh?.watch && <NewFlips entries={freshEntries} watch={fresh.watch} onOpen={card => openCard(card, NEW_QUERY)} />}
            <h3>Or start with a set</h3>
            <ul className={styles.sets}>{SETS.map(({ name, query, art }) => <li key={name}><button type="button" onClick={() => search(query)}>
                <span className={styles.fan} aria-hidden="true">{art.map(id => <img key={id} src={`/favorites/${id}.png`} alt="" decoding="async" />)}</span>
                <b>{name}</b>
            </button></li>)}</ul>
        </> : <>
            {(!card || single) && <>{box}<Goals settings={settings} onChange={openGoals} /></>}
            {(run || stopped) && <FlipBar bar={run ? { state: "running", ...run } : { state: "stopped", error: pricing === "error" }} flips={bestCards(entries).length} onStop={stopRun} onContinue={keepChecking} />}
            {landing && !card && <LandedFlips entries={entries} onOpen={openCard} />}
            {result.state === "error" && <div className={styles.empty} role="alert">
                <h1>Flips didn't load</h1><p className={styles.lead}>Check your connection and try again.</p>
                <button type="button" className={styles.primary} onClick={() => setAttempt(n => n + 1)}>Try again</button>
            </div>}
            {market && !landing && !entries.length && (isNewQuery(place.query) ? <div className={styles.empty}>
                <h1>No new flips yet</h1><p className={styles.lead}>Fast-selling cards are checked for new listings through the day.</p>
            </div> : <div className={styles.empty}>
                <h1>Nothing found for “{market.label}”</h1><p className={styles.lead}>{market.sample ? "The samples cover Delta Reign, 30th Celebration, its Classic Collection and McDonald's 2026." : market.label === "popular cards" ? "The list of fast-selling cards updates once a day. Until then, search a set or card." : "Check the spelling, or search the set's name."}</p>
            </div>)}
            {market && single && <div className={styles.single}><Checked market={market} onAgain={searchAgain} />{!single.best && <KeepLooking {...carryOn} />}<More coverage={market.coverage} {...carryOn} /></div>}
            {(card || market && !landing && entries.length > 0) && (card
                ? <FlipCardView key={card.card.id} entry={card} settings={settings} backLabel={single ? undefined : !market || market.label === "popular cards" || isNewQuery(place.query) ? "All flips" : `${market.label} flips`} onBack={closeCard} onGoals={openGoals} />
                : <FlipResults market={market!} entries={entries} settings={settings} onOpen={openCard} {...carryOn} />)}
            {market?.next && !landing && !place.card && entries.some(entry => entry.best) && <button type="button" className={`${styles.secondary} ${styles.next}`} onClick={() => search(market.next!)}>Check more fast-selling cards</button>}
        </>}
        <Drawer open={goalsOpen} onClose={() => setGoalsOpen(false)} title="Goals and costs">
            {goalsOpen && <FlipCosts settings={settings} onSave={next => { setSettings(next); saveSettings(next); setGoalsOpen(false); }} />}
        </Drawer>
    </div>;
}
