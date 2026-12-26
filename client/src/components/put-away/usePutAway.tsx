import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { createPortal, flushSync } from "react-dom";
import type { PutAway } from "../../../../shared/history.ts";
import { useBack } from "../../back.ts";
import { savePutAway } from "../history/load.ts";
import { PUT_ICONS } from "./icons.tsx";
import type { PutAwayItem } from "./SwipeRow.tsx";
import styles from "./PutAway.module.css";

const MESSAGE_MS = 8000, LIT_MS = 2000, FLIGHT_MS = 760, CLOSE_UP_MS = 420;
const EASE_OUT = "cubic-bezier(.22, 1, .36, 1)", EASE_IN_OUT = "cubic-bezier(.65, 0, .35, 1)";
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

type State = PutAway | null;
interface Message { key: number; text: string; undo?: () => void; view?: boolean; /** The same Undo once its page is gone: it only saves. */ undoAway?: () => Promise<unknown> }
/** Shows an Undo whose page was left while it was still on offer. Set while PutAwayLeftover is on the page. */
let showLeftover: ((message: Message | null) => void) | null = null;
export interface PutAwayActions {
    /** What the person last chose for one on this page, else what the server said. */
    stateOf: (item: Pick<PutAwayItem, "id" | "archived">) => State;
    act: (items: readonly PutAwayItem[], to: State) => void;
    /** The one whose choices a swipe opened. */
    swiped: string | null;
    setSwiped: (id: string | null) => void;
}

/** Archiving and deleting cards in a list, shared by every list that offers it. The card goes at once, a message offers Undo,
 * and an archived one flies into the Archived button, so it's clear where it went. `onCount` hears how many more are archived. */
export function usePutAway(page: RefObject<HTMLElement | null>, { onView, onCount, onLeft, save = savePutAway }: {
    /** Opens the archive; left out where it is already showing. */
    onView?: (() => void) | undefined; onCount?: (change: number) => void; /** Told before the list changes. */ onLeft?: (ids: string[]) => void; save?: (ids: readonly string[], put: State) => Promise<unknown>;
}) {
    const [chosen, setChosen] = useState<ReadonlyMap<string, State>>(new Map());
    const [message, setMessage] = useState<Message | null>(null), [swiped, setSwiped] = useState<string | null>(null);
    const [landing, setLanding] = useState<"flying" | "lit" | null>(null);
    const saving = useRef<Promise<unknown>>(Promise.resolve()), latest = useRef(chosen), flight = useRef<Animation | null>(null), mounted = useRef(true);
    const offered = useRef<Message | null>(null);
    offered.current = message;
    useEffect(() => { mounted.current = true; return () => { mounted.current = false; flight.current?.cancel(); if (offered.current?.undoAway) showLeftover?.(offered.current); }; }, []);
    const stateOf: PutAwayActions["stateOf"] = ({ id, archived }) => { const own = latest.current.get(id); return own !== undefined ? own : archived ? "archived" : null; };

    useBack(swiped !== null, () => setSwiped(null));
    useEffect(() => {
        if (swiped === null) return;
        const away = (event: globalThis.PointerEvent) => { if (!(event.target as Element).closest?.(`[data-put-row="${CSS.escape(swiped)}"]`)) setSwiped(null); };
        document.addEventListener("pointerdown", away);
        return () => document.removeEventListener("pointerdown", away);
    }, [swiped]);
    useEffect(() => {
        if (landing !== "lit") return;
        const timer = setTimeout(() => setLanding(null), LIT_MS);
        return () => clearTimeout(timer);
    }, [landing]);

    /** Shows the change now; the rest of the list closes up behind it. */
    function place(changes: readonly (readonly [string, State])[], count: number) {
        const parts = () => [...page.current?.querySelectorAll<HTMLElement>("[data-put-row], [data-put-day]") ?? []], still = calm();
        const before = new Map(still ? [] : parts().map(part => [part, part.getBoundingClientRect().top]));
        const focused = document.activeElement?.closest<HTMLElement>("[data-put-row]"), next = (focused?.nextElementSibling ?? focused?.previousElementSibling) as HTMLElement | null;
        latest.current = new Map([...latest.current, ...changes]);
        flushSync(() => { setChosen(latest.current); setSwiped(null); if (count) onCount?.(count); });
        if (focused && !focused.isConnected && next?.isConnected) next.querySelector<HTMLElement>("[data-put-front] button")?.focus({ preventScroll: true });
        for (const [part, top] of before) {
            const moved = part.isConnected ? top - part.getBoundingClientRect().top : 0;
            if (moved) part.animate([{ transform: `translateY(${moved}px)` }, { transform: "none" }], { duration: CLOSE_UP_MS, easing: EASE_OUT });
        }
    }

    function act(items: readonly PutAwayItem[], to: State) {
        const from = items.flatMap(item => (item.ids ?? [item.id]).map(id => [id, stateOf(item)] as const)), ids = from.map(([id]) => id);
        const archived = items.filter(item => stateOf(item) === "archived").length, change = (to === "archived" ? items.length : 0) - archived;
        const card = to === "archived" && items.length === 1 ? page.current?.querySelector<HTMLElement>(`[data-put-row="${CSS.escape(items[0]!.id)}"] > [data-put-front]`) : null;
        const start = card?.getBoundingClientRect(), ghost = card && start?.width && !calm() ? card.cloneNode(true) as HTMLElement : null;
        const what = items.length === 1 ? items[0]!.name : `${items.length} cards`;
        const undo = () => { place(from, -change); setLanding(null); setMessage(null); send(groups(from), () => place(ids.map(id => [id, to]), change), "That couldn't be undone. Try again."); };
        showLeftover?.(null);
        onLeft?.(ids);
        place(ids.map(id => [id, to]), change);
        setLanding(to === "archived" ? ghost ? "flying" : "lit" : null);
        // A card's row stands for all its searches, so it says how many went.
        const searches = items.length === 1 && ids.length > 1 ? `, ${ids.length} searches` : "";
        flushSync(() => setMessage({ key: Date.now(), text: `${what} ${to === "archived" ? "archived" : to === "deleted" ? "deleted" : "put back"}${searches}`, undo, view: to === "archived",
            undoAway: () => saving.current.then(async () => { for (const [ids, put] of groups(from)) await save(ids, put); }) }));
        if (ghost) fly(ghost, start!);
        send([[ids, to]], () => { place(from, -change); setLanding(null); }, `${what} couldn't be ${to === "archived" ? "archived" : to === "deleted" ? "deleted" : "put back"}. Try again.`);
    }
    /** One at a time, in the order they were chosen, so an Undo never overtakes what it undoes. */
    function send(changes: readonly (readonly [readonly string[], State])[], revert: () => void, failure: string) {
        saving.current = saving.current.then(async () => {
            try { for (const [ids, put] of changes) await save(ids, put); }
            catch { if (mounted.current) { revert(); setMessage({ key: Date.now(), text: failure }); } }
        });
    }
    /** Into the Archived button, or into the message's own link while that button is scrolled out of sight. */
    function fly(ghost: HTMLElement, start: DOMRect) {
        const seen = (node: Element | null | undefined) => { const box = node?.getBoundingClientRect(); return box && box.width && box.top >= 0 && box.bottom <= innerHeight ? box : null; };
        const end = seen(page.current?.querySelector("[data-archive-button]")) ?? seen(document.querySelector("[data-archive-link]"));
        if (!end || !page.current) { setLanding("lit"); return; }
        ghost.classList.add(styles.ghost!);
        ghost.inert = true;
        ghost.querySelectorAll("[data-entry]").forEach(node => node.removeAttribute("data-entry"));
        Object.assign(ghost.style, { width: `${start.width}px`, height: `${start.height}px`, left: "0px", top: "0px" });
        page.current.append(ghost);
        // A sized container can hold what is fixed inside it, so measure where the corner really is.
        const zero = ghost.getBoundingClientRect(), x = start.left - zero.left, y = start.top - zero.top, small = 32 / start.height;
        const toX = end.left + 14 - zero.left, toY = end.top + end.height / 2 - 16 - zero.top;
        const at = (left: number, top: number, scale: number) => `translate(${left}px, ${top}px) scale(${scale})`;
        const animation = flight.current = ghost.animate([
            { transform: at(x, y, 1), opacity: 1 }, { opacity: 1, offset: .75 }, { transform: at(toX, toY, small), opacity: 0 },
        ], { duration: FLIGHT_MS, easing: EASE_IN_OUT, fill: "both" });
        animation.finished.then(() => setLanding(now => now === "flying" ? "lit" : now), () => {}).finally(() => ghost.remove());
    }

    return { stateOf, act, swiped, setSwiped, landing,
        /** Resolves once everything chosen so far is saved, so a list read after it is up to date. */
        settled: () => saving.current,
        message: <MessageBar message={message} page={page} onClose={() => setMessage(null)} onView={onView} /> };
}
const groups = (from: readonly (readonly [string, State])[]) => {
    const found = new Map<State, string[]>();
    for (const [id, state] of from) found.set(state, [...found.get(state) ?? [], id]);
    return [...found].map(([state, ids]) => [ids, state] as const);
};

/** Keeps the last Undo in reach after its page was left. `onUndone` hears when the lists have changed. */
export function PutAwayLeftover({ onUndone }: { onUndone: () => void }) {
    const [message, setMessage] = useState<Message | null>(null), nowhere = useRef<HTMLElement>(null);
    useEffect(() => { showLeftover = setMessage; return () => { showLeftover = null; }; }, []);
    const undo = () => {
        setMessage(null);
        message!.undoAway!().then(onUndone, () => setMessage({ key: Date.now(), text: "That couldn't be undone. Try again.", undoAway: message!.undoAway! }));
    };
    return message && <MessageBar message={{ key: message.key, text: message.text, undo }} page={nowhere} onClose={() => setMessage(null)} />;
}

/** What just happened, with a way to take it back. It leaves by itself, but never while it's being used. */
function MessageBar({ message, page, onClose, onView }: { message: Message | null; page: RefObject<HTMLElement | null>; onClose: () => void; onView?: (() => void) | undefined }) {
    const [held, setHeld] = useState(false), [left, setLeft] = useState(0);
    useLayoutEffect(() => { if (message) setLeft(page.current?.getBoundingClientRect().left ?? 0); else setHeld(false); }, [message?.key]);
    useEffect(() => {
        if (!message || held) return;
        const timer = setTimeout(onClose, MESSAGE_MS);
        return () => clearTimeout(timer);
    }, [message?.key, held]);
    return createPortal(<div className={styles.messages} role="status" style={{ "--page-left": `${left}px` } as React.CSSProperties}>
        {message && <div key={message.key} className={styles.message} onPointerEnter={event => { if (event.pointerType === "mouse") setHeld(true); }} onPointerLeave={() => setHeld(false)}
            onFocus={event => { if (event.target.matches(":focus-visible")) setHeld(true); }} onBlur={() => setHeld(false)}>
            <p>{message.text}</p>
            {message.undo && <button type="button" onClick={message.undo}>Undo</button>}
            {message.view && onView && <button type="button" data-archive-link onClick={() => { onClose(); onView(); }}>View archive</button>}
        </div>}
    </div>, document.body);
}

/** A page's title with the way into its archive, which shows only while something is in there. */
export function ArchiveTitle({ children, count, landing, onOpen }: { children: ReactNode; count: number; landing: "flying" | "lit" | null; onOpen: () => void }) {
    const shown = landing === "flying" ? count - 1 : count;
    return <div className={styles.title}>{children}
        {count > 0 && <button type="button" className={styles.archived} data-archive-button data-lit={landing === "lit" || undefined} onClick={onOpen} aria-label={`Archived, ${count}`}>
            {PUT_ICONS.archive}Archived{shown > 0 && <b>{shown.toLocaleString("en-US")}</b>}</button>}
    </div>;
}
/** On one that a search found in the archive. */
export const ArchivedTag = () => <span className={styles.tag}>{PUT_ICONS.archive}Archived</span>;
