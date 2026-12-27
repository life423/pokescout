import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { HistoryCards, HistoryEntry, HistoryKind } from "../../../../shared/history.ts";
import { entryState, pushEntry, useBack } from "../../back.ts";
import { useWide } from "../../phone.ts";
import { SavedSearch } from "../common/SavedSearch.tsx";
import { SwipeRow } from "../put-away/SwipeRow.tsx";
import { ArchiveTitle, usePutAway } from "../put-away/usePutAway.tsx";
import { lookups } from "./deals.ts";
import { loadCards, loadHistory, type HistoryPlace } from "./load.ts";
import { OpenedEntry, type HistoryActions } from "./OpenedEntry.tsx";
import { EntryRow } from "./parts.tsx";
import { dayText, HISTORY_NAME, KINDS, type Left } from "./words.ts";
import { useBackOnline } from "../../back-online.ts";
import styles from "./History.module.css";

type List = { state: "loading" } | { state: "error" } | { state: "ready"; entries: HistoryEntry[]; next: string | null; more?: "loading" | "error" };
const savedPlace = (flips: boolean): HistoryPlace => {
    const place = entryState().past ?? {};
    // One left open on a flip before Flip was hidden.
    return flips || place.kind !== "flip" && place.open?.kind !== "flip" ? place : { archived: place.archived, text: place.text };
};
const TYPING_MS = 250;
const idsOf = (entry: HistoryEntry) => entry.ids ?? [entry.id];
const leftOf = (left: ReadonlyMap<string, Left>, entry: HistoryEntry) => { const id = lookups(entry).find?.id; return id ? left.get(id) : undefined; };

/** Every past search and grade, newest first, and the archive of the ones put away. Opening one shows it as it was: beside the list where there is room, on its own elsewhere. */
export function HistoryPage({ flips, actions }: { flips: boolean; actions: HistoryActions }) {
    const [place, setPlace] = useState<HistoryPlace>(() => savedPlace(flips));
    const [text, setText] = useState(place.text ?? "");
    const [list, setList] = useState<List>({ state: "loading" });
    const [cards, setCards] = useState<HistoryCards["cards"]>([]), readingCards = useRef<AbortController | null>(null);
    const [attempt, setAttempt] = useState(0), [archived, setArchived] = useState(0);
    // What a recheck of an opened card found, so its row doesn't go on showing a deal that is gone.
    const [left, setLeft] = useState<ReadonlyMap<string, Left>>(new Map());
    const wide = useWide();
    const shownArchive = useRef(place.archived);
    const paging = useRef<AbortController | null>(null), scrolled = useRef(0), search = useRef<HTMLDivElement>(null), page = useRef<HTMLDivElement>(null);

    /** Writes the place into this step of the browser's history, or a new one. */
    function show(next: HistoryPlace, step = false) {
        if (step) pushEntry(window.location.href, { past: next }); else window.history.replaceState({ ...entryState(), past: next }, "");
        setPlace(next);
    }
    const away = usePutAway(page, { onView: place.archived ? undefined : openArchive, onCount: change => setArchived(count => Math.max(0, count + change)),
        // On its own, an open one has nothing left to show. The list does, even for one opened from Find, so Undo stays in reach.
        onLeft: ids => { if (place.open && ids.includes(place.open.id)) { if (alone && place.stepped && place.from !== "find") window.history.back(); else show({ ...place, open: undefined, stepped: false, from: undefined }); } } });
    useEffect(() => {
        const back = () => { const past = savedPlace(flips); setPlace(past); setText(past.text ?? ""); };
        window.addEventListener("popstate", back);
        return () => window.removeEventListener("popstate", back);
    }, []);
    useEffect(() => {
        const wanted = text.trim();
        if (wanted === (place.text ?? "")) return;
        const timer = setTimeout(() => show({ kind: place.kind, archived: place.archived, text: wanted || undefined }), TYPING_MS);
        return () => clearTimeout(timer);
    }, [text, place]);
    useEffect(() => {
        const controller = new AbortController();
        const other = shownArchive.current !== place.archived;
        shownArchive.current = place.archived;
        setList(current => current.state === "ready" && !other ? current : { state: "loading" });
        away.settled().then(() => loadHistory({ ...place, flips }, controller.signal)).then(({ entries, next, archived }) => { if (!controller.signal.aborted) { setList({ state: "ready", entries, next }); setArchived(archived); } },
            () => { if (!controller.signal.aborted) setList({ state: "error" }); });
        return () => { controller.abort(); paging.current?.abort(); };
    }, [place.kind, place.text, place.archived, attempt]);
    useBackOnline(list.state === "error", () => { setList({ state: "loading" }); setAttempt(n => n + 1); });
    /** What the box can finish and offer, read again each time it is used. Without it, the box still searches. */
    function readCards() {
        readingCards.current?.abort();
        const { signal } = readingCards.current = new AbortController();
        away.settled().then(() => loadCards(flips, signal)).then(found => { if (!signal.aborted) setCards(found); }, () => {});
    }
    useEffect(() => { if (place.text) readCards(); return () => readingCards.current?.abort(); }, []);
    // Under a filter or in the archive, only what is there.
    const offered = useMemo(() => cards.filter(card => (!place.kind || card.kinds.includes(place.kind)) && (!place.archived || card.archived)), [cards, place.kind, place.archived]);
    async function more() {
        if (list.state !== "ready" || !list.next || list.more === "loading") return;
        const controller = paging.current = new AbortController();
        setList({ ...list, more: "loading" });
        try {
            const older = await loadHistory({ ...place, flips, before: list.next }, controller.signal);
            if (!controller.signal.aborted) setList({ state: "ready", entries: [...list.entries, ...older.entries], next: older.next });
        } catch { if (!controller.signal.aborted) setList({ ...list, more: "error" }); }
    }

    // A search finds archived ones too, and says so. Otherwise each list has only its own.
    const entries = (list.state === "ready" ? list.entries : []).filter(entry => {
        const state = away.stateOf(entry);
        return state !== "deleted" && (place.archived ? state === "archived" : Boolean(place.text) || state !== "archived");
    });
    // Beside the list, something is always open: the newest until one is chosen.
    // A card looked up again since it was opened shows the newest of it.
    const open = place.open ? entries.find(entry => idsOf(entry).includes(place.open!.id)) ?? place.open : wide ? entries[0] : undefined, alone = !wide && Boolean(open);
    function openEntry(entry: HistoryEntry) {
        if (wide) { show({ ...place, open: entry, stepped: false }); return; }
        scrolled.current = window.scrollY;
        show({ ...place, open: entry, stepped: true, from: undefined }, true);
        window.scrollTo({ top: 0 });
    }
    function close() {
        if (place.stepped) window.history.back(); else show({ ...place, open: undefined });
    }
    // An entry opened as its own step is undone by Back itself; one the page was reopened on needs telling.
    useBack(alone && !place.stepped, close);
    const wasAlone = useRef(alone), lastOpen = useRef(open?.id);
    useLayoutEffect(() => {
        if (wasAlone.current && !alone) {
            window.scrollTo({ top: scrolled.current });
            page.current?.querySelector<HTMLElement>(`[data-entry="${lastOpen.current}"]`)?.focus({ preventScroll: true });
        }
        wasAlone.current = alone;
    }, [alone]);
    useEffect(() => { if (open) lastOpen.current = open.id; }, [open?.id]);
    function openArchive() {
        setText("");
        show({ archived: true }, true);
        window.scrollTo({ top: 0 });
    }

    const chips: (HistoryKind | undefined)[] = [undefined, "find", "value", ...flips ? ["flip" as const] : [], "grade"];
    const days = new Map<string, HistoryEntry[]>();
    for (const entry of entries) { const day = dayText(entry.at); days.set(day, [...days.get(day) ?? [], entry]); }
    return <div ref={page} className={styles.page}>
        <div hidden={alone}>
            <header className={styles.intro}>
                {place.archived ? <><BackButton onClick={() => window.history.back()}>{HISTORY_NAME}</BackButton><h2>Archived</h2><p>Cards you put away. They stay here until you put them back or delete them.</p></>
                    : <><ArchiveTitle count={archived} landing={away.landing} onOpen={openArchive}><h2>{HISTORY_NAME}</h2></ArchiveTitle><p>Every card you've searched, priced or graded. Opening one is free.</p></>}
            </header>
            <div className={styles.tools}>
                <div ref={search}><SavedSearch text={text} onText={setText} cards={offered} label={place.archived ? "Search archived cards" : "Search your recent cards"} placeholder={place.archived ? "Search archived cards" : "Card, set or grade"} state="Condition" noun={count => `${count} saved`} onEngage={readCards} /></div>
                <div className={styles.chips} role="group" aria-label="Show">{chips.map(kind => <button key={kind ?? "all"} type="button" aria-pressed={place.kind === kind}
                    onClick={() => show({ kind, archived: place.archived, text: place.text })}>{kind ? KINDS[kind].short : "All"}</button>)}</div>
            </div>
        </div>
        <div className={styles.split}>
            <div hidden={alone} className={styles.list} aria-busy={list.state === "loading" || undefined}>
                {list.state === "loading" && <ul className={styles.rows} aria-label="Loading your recent cards">{[0, 1, 2, 3, 4].map(n => <li key={n} className={styles.waiting} />)}</ul>}
                {list.state === "error" && <Message failed title="Your recent cards didn't load" text="They're still saved. Check your connection and try again."><button type="button" onClick={() => { setList({ state: "loading" }); setAttempt(n => n + 1); }}>Try again</button></Message>}
                {list.state === "ready" && !entries.length && (place.text ? <Message title={`Nothing matches “${place.text}”`} text="Try the card's name or its set."><button type="button" onClick={() => { setText(""); search.current?.querySelector("textarea")?.focus(); }}>Clear search</button></Message>
                    : <Message title={place.archived ? "Nothing archived" : place.kind ? `Nothing under ${KINDS[place.kind].short} yet` : "Nothing here yet"} text={place.archived ? "Cards you archive wait here." : place.kind === "grade" ? "Cards you grade show up here." : "What you look up shows up here."} />)}
                {[...days].map(([day, rows]) => <section key={day}><h3 className={styles.day} data-put-day>{day}</h3>
                    <ul className={styles.rows}>{rows.map(entry => <SwipeRow key={entry.id} item={entry} away={away}><EntryRow entry={entry} current={wide && open?.id === entry.id} left={leftOf(left, entry)} archived={!place.archived && away.stateOf(entry) === "archived"} onOpen={() => openEntry(entry)} /></SwipeRow>)}</ul></section>)}
                {list.state === "ready" && list.next && <div className={styles.more}>
                    {list.more === "error" && <p role="alert">Older ones didn't load.</p>}
                    <button type="button" disabled={list.more === "loading"} onClick={() => void more()}>{list.more === "loading" ? "Loading…" : "Show older"}</button></div>}
            </div>
            {open && <div className={styles.opened} data-kind={lookups(open).find ? "find" : open.kind}>
                {alone && <BackButton onClick={close}>{place.stepped && place.from === "find" ? KINDS.find.long : place.archived ? "Archived" : HISTORY_NAME}</BackButton>}
                <OpenedEntry key={open.id} entry={open} focus={alone} actions={actions} away={away} onLeft={(id, found) => setLeft(known => new Map(known).set(id, found))} />
            </div>}
        </div>
        {away.message}
    </div>;
}

function BackButton({ onClick, children }: { onClick: () => void; children: string }) {
    return <button type="button" className={styles.back} onClick={onClick}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 5.5-6.5 6.5 6.5 6.5" /></svg>{children}</button>;
}
function Message({ title, text, failed, children }: { failed?: boolean; title: string; text: string; children?: React.ReactNode }) {
    return <div className={styles.message} role={failed ? "alert" : "status"}><p className={styles.messageTitle}>{title}</p><p>{text}</p>{children}</div>;
}
