import { useMemo, useRef, useState, type CSSProperties, type PointerEvent } from "react";
import { compare, copyLabel, isBeaten, keptCopies, money, spotTone, stackCopies, type Copy } from "./cards-to-beat.ts";
import { Price, keyOf, takeoff, useLandings, type Fly } from "./card-landing.tsx";
import { fallBack, largerPhoto } from "./listing-photo.ts";
import { BeatStatus } from "./BeatStatus.tsx";
import type { CardsToBeatProps } from "./CardsToBeat.tsx";
import { ConditionMark } from "../common/ConditionMark.tsx";
import styles from "./CardRing.module.css";

// Cards to beat on a phone: the same stacks, on a ring. The one in front is large enough to see. When a cheaper copy takes
// the top of a stack the ring turns to it; a swipe or a tap on a price turns it by hand, and it then stays put until the
// search has its winner. A tap on the front card opens its listing,
// and a tap on a card beside it brings that one to the front.
const SHORT: Record<string, string> = { "Near mint or better": "NM+", "Near mint": "NM", "Lightly played": "LP", "Moderately played": "MP", "Heavily played": "HP", "Damaged": "DMG" };
/** Copies drawn in each stack. Stacks stay small; the count under the front card says how many there are. */
const DRAWN = 4;
const SWIPE_PX = 28;
/** A mouse that moved this far was dragging, even when it came back. For a finger the browser itself decides what was a tap. */
const TAP_PX = 10;

/** The copy in flight is drawn over the ring, and lands where its stack rests once the ring has turned. */
const fly: Fly = (section, target, id) => {
    const stage = target.parentElement!.getBoundingClientRect(), height = target.offsetHeight, { from, seen, source } = takeoff(section, id);
    const at = (box: { left: number; top: number; width: number; height: number }) => ({ x: box.left + box.width / 2 - stage.left - stage.width / 2, y: box.top + box.height / 2 - stage.top - target.offsetTop - height / 2, scale: box.height / height });
    const start = from ? at(from) : { x: 0, y: -height * .7, scale: .6 }, end = at(section.querySelector("[data-rest]")!.getBoundingClientRect());
    const pose = (x: number, y: number, scale: number, turn = 0, tilt = 0) => `translate(${x}px, ${y}px) scale(${scale}) rotateY(${turn}deg) rotateZ(${tilt}deg)`;
    const lift: Keyframe[] = [{ transform: pose(start.x, start.y, start.scale), opacity: seen ? 1 : 0, easing: "ease-out" },
        { offset: .18, transform: pose(start.x, start.y - 12, start.scale * 1.1, 0, -3), opacity: 1, easing: "cubic-bezier(.5,0,.2,1)" }];
    const leads = target.dataset.lead !== undefined;
    const card = target.animate(leads
        ? [...lift, { offset: .8, transform: pose(end.x, end.y - 10, end.scale * 1.08, -16, 2), easing: "cubic-bezier(.3,0,.3,1)" }, { transform: pose(end.x, end.y, end.scale), opacity: 1 }]
        // Not the cheapest: it tips away over the stack and slips in behind.
        : [...lift, { offset: .74, transform: pose(end.x + 10, end.y - height * end.scale * .42, end.scale * .9, 22, 6), opacity: 1 }, { transform: pose(end.x + 8, end.y - 8, end.scale * .86, 30, 4), opacity: 0 }],
    { duration: leads ? 760 : 700, id: "card-landing", fill: "forwards" });
    return { card, source };
};

export function CardRing({ spots, listings, photos, left, bestId, leadingId, unchecked = 0, notWorthOpening = 0, onOpen }: CardsToBeatProps) {
    const section = useRef<HTMLElement>(null), count = spots.length;
    const copies = useMemo(() => keptCopies(photos, listings, spots), [photos, listings, spots]);
    const { placed, arriving } = useLandings(copies, count, section, fly);
    const winner = left ? null : bestId;
    const stacks = stackCopies(copies.filter(copy => placed.has(keyOf(copy))), count, winner);
    const landed = stacks.map(stack => stack.filter(copy => keyOf(copy) !== arriving));
    const crowned = winner ? landed.map(stack => stack[0]).find(copy => copy?.id === winner) : undefined;

    // It opens on the copy that is ahead. held: turned by hand. Whatever deserves the front takes it as it changes, so a later turn by hand is never undone by the same event.
    const [{ front, held, cause }, setTurn] = useState({ front: copies.find(copy => copy.id === leadingId)?.spot ?? 0, held: false, cause: "" });
    const flying = copies.find(copy => keyOf(copy) === arriving), leads = flying !== undefined && stacks[flying.spot]![0] === flying;
    const next = crowned ? { spot: crowned.spot, cause: "won " + crowned.id }
        : leads ? { spot: flying.spot, cause: "leads " + flying.id }
        : landed[front]!.length ? null : { spot: landed.findIndex(stack => stack.length), cause: "filled" };
    if (next && next.spot >= 0 && next.cause !== cause && (crowned || !held)) setTurn({ front: next.spot, held: false, cause: next.cause });
    const turnTo = (spot: number) => setTurn({ front: (spot + count) % count, held: true, cause });
    /** 0 is in front, 1 and -1 beside it. A fourth stack waits at the back in seat 2, and a fifth shares the back in seat -2. */
    const seat = (spot: number) => { const steps = (spot - front + count) % count; return steps > 2 || steps === 2 && count === 3 ? steps - count : steps; };

    // A finger on the front card tilts it and moves the light across the foil.
    const swipe = useRef<number | null>(null);
    // The copy under the finger as it came down, so one landing mid-tap is never opened in its place. Null once a mouse drags.
    const pressed = useRef<{ id?: string; pointer: number; x: number; y: number } | null>(null);
    const light = (event: PointerEvent<HTMLElement>) => {
        const box = event.currentTarget.getBoundingClientRect(), x = (event.clientX - box.left) / box.width, y = (event.clientY - box.top) / box.height;
        for (const [name, value] of [["--tilt-x", `${(.5 - y) * 16}deg`], ["--tilt-y", `${(x - .5) * 30}deg`], ["--light-x", `${x * 100}%`], ["--light-y", `${y * 100}%`], ["--lit", "1"]] as const) event.currentTarget.style.setProperty(name, value);
    };
    // A mouse resting on the page can move or leave while a finger taps. Only the pointer that pressed has a say in its press.
    const pressing = (event: PointerEvent<HTMLElement>) => event.pointerId === pressed.current?.pointer;
    const settle = (event: PointerEvent<HTMLElement>) => { if (swipe.current !== null && pressed.current && !pressing(event)) return; swipe.current = null; for (const name of ["--tilt-x", "--tilt-y", "--lit"]) event.currentTarget.style.removeProperty(name); };

    // Five prices leave no room for "+ ship" beside a name or for the cents of a four-figure price, so there a plus follows whole dollars; the line above says it in full.
    const tight = count > 4;
    const lead = landed[front]![0], size = landed[front]!.length, won = crowned !== undefined && lead === crowned;
    const gap = lead && crowned && !won ? compare(lead, crowned) : null;
    const verdict = lead && [!lead.delivered && "+ ship", isBeaten(landed, front) ? "Better condition costs less" : gap && `${gap.price}, ${gap.condition}`].filter(Boolean).join(", ");
    const open = (id: string) => { turnTo(front); onOpen?.(id); };
    return <section ref={section} className={styles.ring} aria-label="Cards to beat">
        <div className={styles.head}>
            <h4>Cards to beat</h4>
            <p><BeatStatus left={left} unchecked={unchecked} notWorthOpening={notWorthOpening} unquoted={landed.some(stack => stack[0]?.delivered === false)} back={styles.back} /></p>
        </div>
        <div className={styles.stage} data-stage data-pair={count === 2 || undefined} onPointerDown={event => { swipe.current = event.clientX; pressed.current = { id: lead?.id, pointer: event.pointerId, x: event.clientX, y: event.clientY }; light(event); }}
            onPointerMove={event => { const from = pressed.current; if (from && event.pointerType === "mouse" && pressing(event) && Math.hypot(event.clientX - from.x, event.clientY - from.y) > TAP_PX) pressed.current = null; light(event); }} onPointerLeave={settle} onPointerCancel={settle}
            onPointerUp={event => {
                const moved = swipe.current === null ? 0 : event.clientX - swipe.current;
                if (Math.abs(moved) > SWIPE_PX) turnTo(front + (moved < 0 ? 1 : -1));
                settle(event);
            }}
            onClick={event => {
                // A tap beside the front card. The price buttons do the same by keyboard.
                const from = pressed.current, box = event.currentTarget.getBoundingClientRect(), half = event.currentTarget.querySelector<HTMLElement>("[data-seat]")!.offsetWidth / 2;
                const away = from ? from.x - box.left - box.width / 2 : 0;
                if (Math.abs(away) > half && (away > 0 || count > 2)) turnTo(front + Math.sign(away));
            }}>
            {spots.map(({ name }, spot) => <div key={name} className={styles.seat} aria-hidden="true" data-seat={seat(spot)} data-won={crowned?.spot === spot || undefined}>
                <div className={styles.stack}>
                    {!landed[spot]!.length && <span className={styles.empty} />}
                    {landed[spot]!.slice(0, DRAWN).map((copy, i) => <Photo key={copy.id} copy={copy} lead={i === 0} style={{ "--i": i } as CSSProperties} />)}
                    {landed[spot]!.length > 0 && <span className={styles.foil} />}
                </div>
            </div>)}
            {flying && <><span className={styles.seat} data-rest data-seat={seat(flying.spot)} /><Photo copy={flying} lead={leads} className={styles.flight} /></>}
            {/* A key press has no finger behind it, so it opens whatever is in front. */}
            {lead && onOpen && <button type="button" className={styles.open} aria-label={copyLabel(spots[front]!, lead)} onClick={event => { const id = event.detail === 0 ? lead.id : pressed.current?.id; if (id) open(id); }}>
                <svg className={styles.cue} aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M14 4h6v6M20 4l-7 7M10 20H4v-6M4 20l7-7" /></svg>
            </button>}
        </div>
        <div className={styles.now}>
            <p data-beaten={!won && isBeaten(landed, front) || undefined}>{lead && <Price key={front} value={lead.price} />}<span>{spots[front]!.name}</span><ConditionMark condition={spotTone(spots[front]!)} /></p>
            {/* The verdict first, then how many copies it is based on. */}
            <p>{!lead ? left ? "None yet" : "None found" : <>
                {won ? <em>✓ Best pick</em> : left && leadingId && lead.id === leadingId ? <em data-ahead>Leading</em> : verdict && <><b>{verdict}</b><i aria-hidden="true">·</i></>}
                <span key={`${front}:${size}`} data-count>{size === 1 ? "1 copy" : `${size} copies`}</span></>}</p>
        </div>
        <ul className={styles.prices} data-tight={tight ? landed.some(stack => stack[0] && stack[0].price >= 1000) ? "long" : true : undefined} style={{ "--spots": count } as CSSProperties}>
            {spots.map((place, spot) => {
                const { name } = place;
                const top = landed[spot]![0], best = crowned?.spot === spot, ahead = Boolean(left && leadingId && top?.id === leadingId), unpaid = top?.delivered === false;
                return <li key={name} data-tone={spotTone(place)} data-won={best || undefined} data-ahead={ahead || undefined}><button type="button" aria-label={[name, top ? `${money(top.price)}${top.delivered ? "" : " plus shipping"}` : "none yet", best ? "best pick" : ahead && "leading"].filter(Boolean).join(", ")} aria-pressed={spot === front} data-beaten={!best && isBeaten(landed, spot) || undefined} onClick={() => turnTo(spot)}>
                    <span>{best && "✓ "}{SHORT[name] ?? name}{!tight && unpaid && " + ship"}</span>{top ? <span className={styles.amount}><Price value={tight && top.price >= 1000 ? Math.round(top.price) : top.price} />{tight && unpaid && "+"}</span> : <strong>–</strong>}
                </button></li>;
            })}
        </ul>
    </section>;
}

function Photo({ copy, lead, className, style }: { copy: Copy; lead: boolean; className?: string; style?: CSSProperties }) {
    return <img data-copy={keyOf(copy)} data-lead={lead || undefined} className={className} style={style} src={copy.image} srcSet={`${copy.image} 170w, ${largerPhoto(copy.image)} 375w`} sizes="140px"
        alt="" draggable={false} decoding="async" referrerPolicy="no-referrer" onError={event => fallBack(event.currentTarget, copy.image)} />;
}
