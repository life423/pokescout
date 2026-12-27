// How a checked copy travels from the photo row to its place in Cards to beat. The row of spots and the phone ring share it.
import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { money, stackCopies, type Copy } from "./cards-to-beat.ts";
import { fallBack, largerPhoto } from "./listing-photo.ts";
import { reducedMotion, useRolling } from "../../motion.ts";

type Box = Pick<DOMRect, "left" | "top" | "width" | "height">;
/** Where a copy lands. frame is the box around its stack. slips: it stops above the stack, and its own picture then slides in behind. fades: it is gone as it lands. */
export interface Goal { box: Box; frame: Box; slips?: boolean; fades?: boolean }
/** Finds a copy's landing place. leads: it is the cheapest of the copies there. */
export type Aim = (section: HTMLElement, copy: Copy, leads: boolean) => Goal;

/** With more copies than this waiting, the ones that lead nothing join their stacks as the next card lands, so the table keeps up with the search. */
const MAX_WAITING = 3;
export const keyOf = (copy: Copy) => `${copy.spot}:${copy.id}`;

export function Price({ value, className }: { value: number; className?: string }) {
    const shown = useRolling(value, 500);
    return <strong className={className}>{money(Math.abs(shown - value) < .005 ? value : value < 20 ? Math.round(shown * 100) / 100 : Math.round(shown))}</strong>;
}

/** Checked copies leave the photo row one at a time, and a stack changes only when its card has landed. flying is on its way;
 * last is the newest to land. With reduced motion, or a stack out of sight, a copy is simply there. */
export function useLandings(copies: Copy[], spots: number, section: RefObject<HTMLElement | null>, aim: Aim) {
    // Whatever is here on the first render is already in place.
    const [placed, setPlaced] = useState<ReadonlySet<string>>(() => new Set(copies.map(keyOf)));
    const [flight, setFlight] = useState<{ key: string; along: string[] } | null>(null);
    const [last, setLast] = useState<string | null>(null);
    const fresh = useRef<string[]>([]), slipping = useRef<string | null>(null);
    const waiting = copies.map(keyOf).filter(key => !placed.has(key));
    const gone = flight !== null && !copies.some(copy => keyOf(copy) === flight.key);
    const place = (keys: string[]) => setPlaced(before => new Set([...before, ...keys]));

    useLayoutEffect(() => {
        if (gone) { setFlight(null); return; }
        if (flight || !waiting.length) return;
        if (reducedMotion() || document.hidden) { leave(section.current, waiting); fresh.current = waiting; place(waiting); return; }
        const busy = waiting.length > MAX_WAITING, leaders = new Set(stackCopies(copies, spots).map(stack => stack[0] && keyOf(stack[0])));
        // The newest is the likeliest to still be in the row.
        const key = busy ? waiting.find(key => leaders.has(key)) ?? waiting.at(-1)! : waiting[0]!;
        setFlight({ key, along: busy ? waiting.filter(other => other !== key && !leaders.has(other)) : [] });
    }, [waiting.join("|"), flight, gone]);

    useLayoutEffect(() => {
        if (!flight) return;
        const copy = copies.find(copy => keyOf(copy) === flight.key);
        if (!copy) return;
        const joining = [flight.key, ...flight.along], there = copies.filter(other => placed.has(keyOf(other)) || joining.includes(keyOf(other)));
        const leads = stackCopies(there, spots)[copy.spot]![0] === copy, goal = aim(section.current!, copy, leads), start = takeoff(section.current!, copy.id);
        leave(section.current, joining);
        const land = (seen: boolean) => {
            fresh.current = flight.along;
            if (seen && goal.slips) slipping.current = flight.key;
            place(joining); setLast(flight.key); setFlight(null);
        };
        const { top, height } = goal.frame;
        if (top > innerHeight - 40 || top + height < 40) { land(false); return; }
        return launch(section.current!, copy, goal, start, waiting.length > MAX_WAITING, land);
    }, [flight]);

    useLayoutEffect(() => {
        for (const key of fresh.current.splice(0)) picture(section.current, key)?.animate({ opacity: [0, 1] }, 200);
        const slid = slipping.current === null ? null : picture(section.current, slipping.current);
        slipping.current = null;
        // It ends wherever its stack holds it: a step behind the leader, or out of sight at the back of a tall one.
        slid?.animate([{ translate: "0 -104%", rotate: "0deg", opacity: 1, filter: "none" }, { opacity: 1, offset: .7 }, {}], { duration: 300, easing: "cubic-bezier(.2,.6,.3,1)", id: "card-landing" });
    }, [placed]);
    return { placed, flying: gone ? null : flight?.key ?? null, last };
}
const picture = (section: HTMLElement | null, key: string) => section?.querySelector<HTMLElement>(`[data-copy="${CSS.escape(key)}"]`) ?? null;

/** The photo row, wherever it is on the page: around Cards to beat, or in the panel pinned above the leading copy. */
function photoRow(section: HTMLElement | null): HTMLElement | null {
    for (let part = section?.parentElement; part; part = part.parentElement) { const row = part.querySelector<HTMLElement>("[data-inspection-row]"); if (row) return row; }
    return null;
}
const inRow = (row: HTMLElement | null, id: string) => row?.querySelector<HTMLElement>(`[data-photo-id="${CSS.escape(id)}"]`);
/** Dims the photos of copies that have left the row for their stacks. */
function leave(section: HTMLElement | null, keys: string[]) {
    const row = photoRow(section);
    for (const key of keys) inRow(row, key.slice(key.indexOf(":") + 1))?.setAttribute("data-dealt", "");
}

/** Where a copy lifts off: its own photo, or the end of the row when its own has already moved out of it. With no row on screen there is none. */
function takeoff(section: HTMLElement, id: string): { box: Box; own: boolean } | null {
    const row = photoRow(section), edge = row?.getBoundingClientRect();
    if (!row || !edge || edge.bottom <= 0 || edge.top >= innerHeight) return null;
    // The row fades out at its right.
    const fade = edge.left + edge.width * .9, own = inRow(row, id)?.querySelector("img")?.getBoundingClientRect();
    if (own && own.width > 0 && own.left < fade) return { box: own, own: true };
    const end = [...row.querySelectorAll("img")].map(photo => photo.getBoundingClientRect()).filter(box => box.width > 0 && box.left < fade).at(-1);
    return end ? { box: { left: Math.min(end.right + 6, edge.right - end.width), top: end.top, width: end.width, height: end.height }, own: false } : null;
}

/** Flies a picture of the copy over the page, in one path from the row to its stack. It scrolls with the page. Returns how to call it off. */
function launch(section: HTMLElement, copy: Copy, { box, frame, slips, fades }: Goal, start: ReturnType<typeof takeoff>, hurry: boolean, landed: (seen: boolean) => void) {
    const card = document.createElement("img");
    card.alt = ""; card.dataset.flight = keyOf(copy); card.src = copy.image; card.srcset = `${copy.image} 170w, ${largerPhoto(copy.image)} 375w`; card.sizes = "140px"; card.referrerPolicy = "no-referrer";
    card.onerror = () => fallBack(card, copy.image);
    Object.assign(card.style, { position: "absolute", zIndex: "6", left: "0", top: "0", boxSizing: "border-box", width: `${box.width}px`, height: `${box.height}px`, borderRadius: "9px", objectFit: "cover",
        background: "var(--surface-raised)", boxShadow: "0 0 0 1px var(--border-control), var(--lift-strong)", pointerEvents: "none" });
    document.body.append(card);
    const home = card.getBoundingClientRect(), middle = (part: Box) => ({ x: part.left + part.width / 2, y: part.top + part.height / 2 });
    const pose = (part: Box, scale = 1, up = 0) => { const at = middle(part), from = middle(home); return `translate(${at.x - from.x}px, ${at.y - from.y - up}px) scale(${part.height / box.height * scale})`; };
    // With no row to come from, a short drop from the top edge of the stack's own box.
    const from = start?.box ?? { ...box, top: Math.min(box.top - 24, frame.top - box.height * .3) };
    const far = Math.hypot(middle(from).x - middle(box).x, middle(from).y - middle(box).y);
    const flight = card.animate([
        { transform: pose(from), opacity: start?.own ? 1 : 0, easing: "ease-out" },
        { offset: .14, transform: pose(from, start ? 1.12 : 1), opacity: 1, easing: slips ? "cubic-bezier(.35,.1,.6,.9)" : "cubic-bezier(.3,.1,.2,1)" },
        ...fades ? [{ offset: .82, opacity: 1 }] : [],
        { transform: pose(box, fades ? .94 : 1), opacity: fades ? 0 : 1 },
    ], { duration: Math.min(820, 340 + far * .6) * (hurry ? .6 : 1), id: "card-landing", /* Its first frame can come just before its clock starts. */ fill: "both" });
    let down = false;
    const clear = () => { flight.onfinish = null; card.remove(); watch.disconnect(); document.removeEventListener("visibilitychange", hide); };
    // Another page or another tab: nothing may fly on over it, and the cards behind it can't wait for a flight nobody sees.
    const hide = () => { clear(); if (!down) { down = true; landed(false); } };
    const watch = new ResizeObserver(() => { if (!section.offsetWidth) hide(); });
    watch.observe(section); document.addEventListener("visibilitychange", hide);
    flight.onfinish = () => {
        down = true; landed(true);
        // The stack's own picture is under it by now.
        card.animate({ opacity: [fades ? 0 : 1, 0] }, { duration: slips ? 40 : 140, fill: "forwards" }).onfinish = clear;
    };
    return () => { if (!down) clear(); };
}
