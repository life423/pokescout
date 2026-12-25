import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { HistoryEntry, HistoryKind } from "../../../../shared/history.ts";
import { entryState, pushEntry, useBack } from "../../back.ts";
import { PAGE_ICONS } from "../../page-icons.tsx";
import { useWide } from "../../phone.ts";
import { loadHistory, type HistoryPlace } from "./load.ts";
import { OpenedEntry, type HistoryActions } from "./OpenedEntry.tsx";
import { EntryPhoto, KindTag } from "./parts.tsx";
import { dayText, HISTORY_NAME, KINDS, rowText, timeText } from "./words.ts";
import styles from "./History.module.css";

type List = { state: "loading" } | { state: "error" } | { state: "ready"; entries: HistoryEntry[]; next: string | null; more?: "loading" | "error" };
const savedPlace = () => entryState().past ?? {};
const TYPING_MS = 250;

/** Every past search and grade, newest first. Opening one shows it as it was: beside the list where there is room, on its own elsewhere. */
export function HistoryPage({ flips, actions }: { flips: boolean; actions: HistoryActions }) {
    const [place, setPlace] = useState<HistoryPlace>(savedPlace);
    const [text, setText] = useState(place.text ?? "");
    const [list, setList] = useState<List>({ state: "loading" });
    const [attempt, setAttempt] = useState(0);
    const wide = useWide();
    const paging = useRef<AbortController | null>(null), scrolled = useRef(0), field = useRef<HTMLInputElement>(null);

    /** Writes the place into this step of the browser's history, or a new one. */
    function show(next: HistoryPlace, step = false) {
        if (step) pushEntry(window.location.href, { past: next }); else window.history.replaceState({ ...entryState(), past: next }, "");
        setPlace(next);
    }
    useEffect(() => {
        const back = () => { const past = savedPlace(); setPlace(past); setText(past.text ?? ""); };
        window.addEventListener("popstate", back);
        return () => window.removeEventListener("popstate", back);
    }, []);
    useEffect(() => {
        const wanted = text.trim();
        if (wanted === (place.text ?? "")) return;
        const timer = setTimeout(() => show({ kind: place.kind, text: wanted || undefined }), TYPING_MS);
        return () => clearTimeout(timer);
    }, [text, place]);
    useEffect(() => {
        const controller = new AbortController();
        setList(current => current.state === "ready" ? current : { state: "loading" });
        loadHistory(place, controller.signal).then(({ entries, next }) => { if (!controller.signal.aborted) setList({ state: "ready", entries, next }); },
            () => { if (!controller.signal.aborted) setList({ state: "error" }); });
        return () => { controller.abort(); paging.current?.abort(); };
    }, [place.kind, place.text, attempt]);
    async function more() {
        if (list.state !== "ready" || !list.next || list.more === "loading") return;
        const controller = paging.current = new AbortController();
        setList({ ...list, more: "loading" });
        try {
            const page = await loadHistory({ ...place, before: list.next }, controller.signal);
            if (!controller.signal.aborted) setList({ state: "ready", entries: [...list.entries, ...page.entries], next: page.next });
        } catch { if (!controller.signal.aborted) setList({ ...list, more: "error" }); }
    }

    const entries = list.state === "ready" ? list.entries : [];
    // Beside the list, something is always open: the newest until one is chosen.
    const open = place.open ?? (wide ? entries[0] : undefined), alone = !wide && Boolean(open);
    function openEntry(entry: HistoryEntry) {
        if (wide) { show({ ...place, open: entry, stepped: false }); return; }
        scrolled.current = window.scrollY;
        show({ ...place, open: entry, stepped: true }, true);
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
            document.querySelector<HTMLElement>(`[data-entry="${lastOpen.current}"]`)?.focus({ preventScroll: true });
        }
        wasAlone.current = alone;
    }, [alone]);
    useEffect(() => { if (open) lastOpen.current = open.id; }, [open?.id]);
    function removed(id: string) {
        setList(current => current.state === "ready" ? { ...current, entries: current.entries.filter(entry => entry.id !== id) } : current);
        close();
    }

    const chips: (HistoryKind | undefined)[] = [undefined, "find", "value", ...flips ? ["flip" as const] : [], "grade"];
    const days = new Map<string, HistoryEntry[]>();
    for (const entry of entries) { const day = dayText(entry.at); days.set(day, [...days.get(day) ?? [], entry]); }
    return <div className={styles.page}>
        <div hidden={alone}>
            <header className={styles.intro}>
                <h2>{HISTORY_NAME}</h2>
                <p>Every search and grade you've done. Opening one is free.</p>
            </header>
            <div className={styles.tools}>
                <label className={styles.search}>
                    <svg viewBox="0 0 24 24" aria-hidden="true">{PAGE_ICONS.search}</svg><span className={styles.hidden}>Search your recent cards</span>
                    <input ref={field} type="search" value={text} placeholder="Search by card or set" enterKeyHint="search" autoComplete="off" maxLength={100} onChange={event => setText(event.target.value)}
                        onKeyDown={event => { if (event.key === "Enter") event.currentTarget.blur(); }} />
                </label>
                <div className={styles.chips} role="group" aria-label="Show">{chips.map(kind => <button key={kind ?? "all"} type="button" aria-pressed={place.kind === kind}
                    onClick={() => show({ kind, text: place.text })}>{kind ? KINDS[kind].short : "All"}</button>)}</div>
            </div>
        </div>
        <div className={styles.split}>
            <div hidden={alone} className={styles.list} aria-busy={list.state === "loading" || undefined}>
                {list.state === "loading" && <ul className={styles.rows} aria-label="Loading your recent cards">{[0, 1, 2, 3, 4].map(n => <li key={n} className={styles.waiting} />)}</ul>}
                {list.state === "error" && <Message title="Your recent cards didn't load" text="Nothing is lost. Try again in a moment."><button type="button" onClick={() => { setList({ state: "loading" }); setAttempt(n => n + 1); }}>Try again</button></Message>}
                {list.state === "ready" && !entries.length && (place.text ? <Message title={`Nothing matches “${place.text}”`} text="Try the card's name or its set."><button type="button" onClick={() => { setText(""); field.current?.focus(); }}>Clear search</button></Message>
                    : <Message title={place.kind ? `Nothing under ${KINDS[place.kind].short} yet` : "Nothing here yet"} text={place.kind === "grade" ? "Cards you grade show up here." : "What you look up shows up here."} />)}
                {[...days].map(([day, rows]) => <section key={day}><h3 className={styles.day}>{day}</h3>
                    <ul className={styles.rows}>{rows.map(entry => <li key={entry.id}><Row entry={entry} current={wide && open?.id === entry.id} onOpen={() => openEntry(entry)} /></li>)}</ul></section>)}
                {list.state === "ready" && list.next && <div className={styles.more}>
                    {list.more === "error" && <p role="alert">Older ones didn't load.</p>}
                    <button type="button" disabled={list.more === "loading"} onClick={() => void more()}>{list.more === "loading" ? "Loading…" : "Show older"}</button></div>}
            </div>
            {open && <div className={styles.opened} data-kind={open.kind}>
                {alone && <button type="button" className={styles.back} onClick={close}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="m14.5 5.5-6.5 6.5 6.5 6.5" /></svg>{HISTORY_NAME}</button>}
                <OpenedEntry key={open.id} entry={open} focus={alone} actions={actions} onRemoved={() => removed(open.id)} />
            </div>}
        </div>
    </div>;
}

function Message({ title, text, children }: { title: string; text: string; children?: React.ReactNode }) {
    return <div className={styles.message} role="status"><p className={styles.messageTitle}>{title}</p><p>{text}</p>{children}</div>;
}

function Row({ entry, current, onOpen }: { entry: HistoryEntry; current: boolean; onOpen: () => void }) {
    const { figure, note, line } = rowText(entry);
    return <button type="button" className={styles.row} data-kind={entry.kind} data-entry={entry.id} aria-current={current || undefined} onClick={onOpen}>
        <EntryPhoto entry={entry} className={styles.thumb} />
        <span className={styles.what}><KindTag kind={entry.kind} /><strong>{entry.name}</strong><span>{line}</span></span>
        <span className={styles.result}><strong>{figure}</strong><span>{note}</span><time dateTime={entry.at}>{timeText(entry.at)}</time></span>
    </button>;
}
