import { useRef, type PointerEvent, type ReactNode } from "react";
import { PUT_ICONS } from "./icons.tsx";
import type { PutAwayActions } from "./usePutAway.tsx";
import styles from "./PutAway.module.css";

/** Android's Back and the browser's own gestures start this close to the screen's edge. */
const EDGE = 24;
const SLOP = 8;
/** A flick this fast, in pixels a millisecond, opens or closes it however short. */
const FLICK = .4;

export interface PutAwayItem { id: string; /** Everything the line stands for, when that is more than one. */ ids?: readonly string[] | undefined; name: string; archived?: boolean | undefined }

/** The two choices for a card, wherever they are offered. */
export function PutAwayButtons({ item, away, className }: { item: PutAwayItem; away: PutAwayActions; className?: string | undefined }) {
    const archived = away.stateOf(item) === "archived";
    return <div className={className}>
        <button type="button" aria-label={`${archived ? "Put back" : "Archive"} ${item.name}`} onClick={() => away.act([item], archived ? null : "archived")}>{archived ? PUT_ICONS.back : PUT_ICONS.archive}<span>{archived ? "Put back" : "Archive"}</span></button>
        <button type="button" data-danger aria-label={`Delete ${item.name}`} onClick={() => away.act([item], "deleted")}>{PUT_ICONS.delete}<span>Delete</span></button>
    </div>;
}

/** One card in a list that can be archived or deleted: swipe it left on a touch screen, or point at it with a mouse.
 * Both only show the choices; nothing happens until one is pressed. Mark what the mouse's buttons cover with `data-covered`. */
export function SwipeRow({ item, away, disabled = false, className, children }: { item: PutAwayItem; away: PutAwayActions; disabled?: boolean; className?: string | undefined; children: ReactNode }) {
    const row = useRef<HTMLLIElement>(null), front = useRef<HTMLDivElement>(null);
    const drag = useRef<{ id: number; x: number; y: number; from: number; at: number; time: number; speed: number; moving: boolean } | null>(null), dragged = useRef(false);
    const open = away.swiped === item.id && !disabled;
    const room = () => (row.current!.querySelector<HTMLElement>("[data-put-buttons]")!.offsetWidth) + 8;

    function down(event: PointerEvent) {
        dragged.current = false;
        if (disabled || event.pointerType === "mouse" || !event.isPrimary || event.clientX < EDGE || event.clientX > window.innerWidth - EDGE || matchMedia("(hover: hover) and (pointer: fine)").matches) return;
        drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, from: open ? -room() : 0, at: open ? -room() : 0, time: event.timeStamp, speed: 0, moving: false };
    }
    function move(event: PointerEvent) {
        const now = drag.current;
        if (!now || event.pointerId !== now.id) return;
        const dx = event.clientX - now.x, dy = event.clientY - now.y;
        if (!now.moving) {
            if (Math.abs(dy) > SLOP && Math.abs(dy) >= Math.abs(dx)) { drag.current = null; return; }
            if (Math.abs(dx) <= SLOP) return;
            now.moving = dragged.current = true;
            front.current!.setPointerCapture(now.id);
            row.current!.dataset.moving = "";
        }
        const most = room(), wanted = now.from + dx, at = wanted > 0 ? 0 : wanted < -most ? -most + (wanted + most) * .2 : wanted;
        now.speed = (at - now.at) / Math.max(1, event.timeStamp - now.time);
        now.at = at; now.time = event.timeStamp;
        front.current!.style.transform = `translateX(${at}px)`;
    }
    function up(event: PointerEvent) {
        const last = drag.current;
        drag.current = null;
        if (!last?.moving || event.pointerId !== last.id) return;
        delete row.current!.dataset.moving;
        front.current!.style.transform = "";
        const opens = event.type === "pointercancel" ? last.from < 0 : last.speed < -FLICK || last.speed <= FLICK && last.at < -room() / 2;
        away.setSwiped(opens ? item.id : null);
    }
    return <li ref={row} className={`${styles.swipe} ${className ?? ""}`} data-put-row={item.id} data-open={open || undefined}>
        <div ref={front} className={styles.front} data-put-front onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}
            // A drag isn't a press, and a press on an open one only closes it.
            onClickCapture={event => { const after = dragged.current; dragged.current = false; if (!after && !open) return; event.preventDefault(); event.stopPropagation(); if (!after) away.setSwiped(null); }}>{children}</div>
        {!disabled && <div className={styles.actions} data-put-buttons><PutAwayButtons item={item} away={away} className={styles.pair} /></div>}
    </li>;
}
