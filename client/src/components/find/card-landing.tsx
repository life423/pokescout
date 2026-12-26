// How a checked copy travels from the photo row to its place in Cards to beat. The row of spots and the phone ring share it.
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { money, stackCopies, type Copy } from "./cards-to-beat.ts";
import { reducedMotion, useRolling } from "../../motion.ts";

/** Plays one copy's flight. target is the copy's own picture; source is the photo it left. */
export type Fly = (section: HTMLElement, target: HTMLElement, id: string) => { card: Animation; source?: Animation };

/** With more copies than this waiting to land, only new leaders still fly; the rest join their stacks at once, so the table keeps up with the search. */
const MAX_WAITING = 3;
export const keyOf = (copy: Copy) => `${copy.spot}:${copy.id}`;

export function Price({ value, className }: { value: number; className?: string }) {
    const shown = useRolling(value, 500);
    return <strong className={className}>{money(Math.abs(shown - value) < .005 ? value : value < 20 ? Math.round(shown * 100) / 100 : Math.round(shown))}</strong>;
}

/** Copies take their places one at a time, or together with the next new leader when many are waiting. arriving is the one in flight: its picture is in the stack, its price is not in the words yet. */
export function useLandings(copies: Copy[], spots: number, section: RefObject<HTMLElement | null>, fly: Fly) {
    // Whatever is here on the first render is already in place.
    const [placed, setPlaced] = useState<ReadonlySet<string>>(() => new Set(copies.map(keyOf)));
    const [arriving, setArriving] = useState<string | null>(null);
    const batch = useRef<string[]>([]);
    const waiting = copies.map(keyOf).filter(key => !placed.has(key));
    const gone = arriving !== null && !copies.some(copy => keyOf(copy) === arriving);

    useLayoutEffect(() => {
        if (gone) { setArriving(null); return; }
        if (arriving !== null || !waiting.length) return;
        const still = reducedMotion() || document.hidden, busy = waiting.length > MAX_WAITING;
        const leaders = new Set(stackCopies(copies, spots).map(stack => stack[0] && keyOf(stack[0])));
        const flying = still ? undefined : busy ? waiting.find(key => leaders.has(key)) : waiting[0];
        batch.current = still ? waiting : busy ? waiting.filter(key => !leaders.has(key)) : [];
        setPlaced(new Set([...placed, ...batch.current, ...flying ? [flying] : []]));
        if (flying) setArriving(flying);
    }, [waiting.join("|"), arriving, gone]);

    useLayoutEffect(() => {
        for (const key of batch.current.splice(0)) card(section.current, key)?.animate({ opacity: [0, 1] }, 200);
    }, [placed]);

    useLayoutEffect(() => {
        if (arriving === null) return;
        const target = card(section.current, arriving), flight = target && fly(section.current!, target, arriving.slice(arriving.indexOf(":") + 1));
        if (!flight) { setArriving(null); return; }
        flight.card.onfinish = () => setArriving(null);
        return () => { flight.card.onfinish = null; flight.card.cancel(); flight.source?.cancel(); };
    }, [arriving]);
    return { placed, arriving: gone ? null : arriving };
}
const card = (section: HTMLElement | null, key: string) => section?.querySelector<HTMLElement>(`[data-copy="${CSS.escape(key)}"]`) ?? null;

type Box = Pick<DOMRect, "left" | "top" | "width" | "height">;
/** Where a copy starts when its photo has already moved past the end of the photo row: where the row fades out. */
const rowEnd = (row: DOMRect): Box => ({ left: row.right - 66, top: row.top + row.height / 2 - 30, width: 44, height: 60 });

/** Where a copy lifts off, dimming its photo while it is away. seen is false when it starts from the row's end instead of its
 * photo. With no row on screen there is no start: the copy drops in from just above its place. */
export function takeoff(section: HTMLElement, id: string): { from?: Box; seen: boolean; source?: Animation } {
    const row = (section.closest("[data-search-progress]") ?? section.parentElement)?.querySelector<HTMLElement>("[data-inspection-row]"), edge = row?.getBoundingClientRect();
    if (!row || !edge || edge.bottom <= 0 || edge.top >= innerHeight) return { seen: false };
    const photo = row.querySelector<HTMLElement>(`[data-photo-id="${CSS.escape(id)}"] img`), from = photo?.getBoundingClientRect();
    if (!photo || !from || from.width <= 0 || from.left < edge.left || from.right >= edge.left + edge.width * .92 || from.bottom <= 0 || from.top >= innerHeight) return { from: rowEnd(edge), seen: false };
    return { from, seen: true, source: photo.animate([{ filter: "brightness(.3)" }, { filter: "brightness(.3)", offset: .75 }, { filter: "none" }], 700) };
}
