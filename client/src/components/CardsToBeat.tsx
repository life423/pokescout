import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { isBeaten, keptCopies, stackCopies, type Copy, type Left, type Spot } from "../cards-to-beat.ts";
import type { CheckedPhoto, PricedListing } from "../search-progress-view.ts";
import { fallBack, largerPhoto } from "../listing-photo.ts";
import { reducedMotion, useRolling } from "../motion.ts";
import { CardBack } from "./CardBack.tsx";
import styles from "./CardsToBeat.module.css";

// Cards to beat: one spot per condition, held by its cheapest checked copy. A cheaper copy flies in and takes the spot;
// the rest stack behind it. Spots are only leaders so far. The mint crown waits until every listing is checked.
const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", minimumFractionDigits: value % 1 ? 2 : 0 }).format(value);
/** Copies shown behind the leader. One more is drawn invisibly, so a copy pushed off the back fades out. */
const BEHIND = 3;
/** With more copies than this waiting to land, only new leaders still fly; the rest join their stacks at once, so the table keeps up with the search. */
const MAX_WAITING = 3;
const keyOf = (copy: Copy) => `${copy.spot}:${copy.id}`;

function Price({ value }: { value: number }) {
    const shown = useRolling(value, 500);
    return <strong className={styles.price}>{money(Math.abs(shown - value) < .005 ? value : value < 20 ? Math.round(shown * 100) / 100 : Math.round(shown))}</strong>;
}

/** Copies take their places one at a time, or together with the next new leader when many are waiting. arriving is the one in flight: its picture is in the stack, its price is not in the words yet. */
function useLandings(copies: Copy[], spots: number, section: React.RefObject<HTMLElement | null>) {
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
        const flight = fly(section.current, arriving);
        if (!flight) { setArriving(null); return; }
        flight.card.onfinish = () => setArriving(null);
        return () => { flight.card.onfinish = null; flight.card.cancel(); flight.source?.cancel(); };
    }, [arriving]);
    return { placed, arriving: gone ? null : arriving };
}
const card = (section: HTMLElement | null, key: string) => section?.querySelector<HTMLElement>(`[data-copy="${CSS.escape(key)}"]`) ?? null;

/** Where a copy starts when its photo has already moved past the end of the photo row, relative to its spot. */
const fromRowEnd = (row: DOMRect, box: DOMRect) => ({ x: row.right - 44 - box.left - box.width / 2, y: row.top + row.height / 2 - box.top - box.height / 2, scale: 44 / box.width });

/** Lifts the checked photo out of the row above and sets it down on its spot: on top when it leads, else around the back. */
function fly(section: HTMLElement | null, key: string) {
    const target = card(section, key);
    if (!section || !target) return null;
    const box = target.parentElement!.getBoundingClientRect(), leads = target.dataset.lead !== undefined;
    const row = section.parentElement?.querySelector<HTMLElement>("[data-inspection-row]"), edge = row?.getBoundingClientRect();
    const source = row?.querySelector<HTMLElement>(`[data-photo-id="${CSS.escape(key.slice(key.indexOf(":") + 1))}"] img`), from = source?.getBoundingClientRect();
    // A photo that has moved past the end of the row starts from where the row fades out. With no row on screen, the copy drops in from just above its spot.
    const seen = from && edge && from.width > 0 && from.left >= edge.left && from.right < edge.left + edge.width * .92 && from.bottom > 0 && from.top < innerHeight;
    const start = seen ? { x: from.left + from.width / 2 - box.left - box.width / 2, y: from.top + from.height / 2 - box.top - box.height / 2, scale: from.width / box.width }
        : edge && edge.bottom > 0 && edge.top < innerHeight ? fromRowEnd(edge, box) : { x: 0, y: -box.height * .6, scale: .9 };
    const at = (x: number, y: number) => `${x}px ${y}px`, tilt = start.x > 0 ? -5 : 5;
    const lift: Keyframe[] = [{ translate: at(start.x, start.y), scale: start.scale, rotate: "0deg", opacity: seen ? 1 : 0, filter: "none", zIndex: 20, easing: "ease-out" },
        { offset: .16, translate: at(start.x, start.y - 10), scale: start.scale * 1.08, rotate: `${tilt / 2}deg`, opacity: 1, filter: "none", zIndex: 20, easing: "cubic-bezier(.5,0,.2,1)" }];
    const over = { translate: at(14, -box.height * .52), scale: .96, rotate: "7deg", filter: "none" };
    const flight = target.animate(leads
        ? [...lift, { offset: .8, translate: "0px -6px", scale: 1.06, rotate: `${tilt / 4}deg`, zIndex: 20, easing: "cubic-bezier(.3,0,.3,1)" }, { zIndex: 20 }]
        // Not the cheapest: it rises over the stack, passes behind it and drops into place.
        : [...lift, { ...over, offset: .62, zIndex: 20, easing: "ease-in-out" }, { ...over, offset: .63, zIndex: 0, easing: "cubic-bezier(.3,0,.2,1)" }, { zIndex: 0 }],
    { duration: leads ? 640 : 760, id: "card-landing" });
    const dim = seen ? source!.animate([{ filter: "brightness(.3)" }, { filter: "brightness(.3)", offset: .75 }, { filter: "none" }], 700) : undefined;
    return { card: flight, source: dim };
}

/** left: what is still unchecked while the search runs; leave it out once the search is over and bestId names its winner.
 * unchecked: listings a finished search never reached. */
export function CardsToBeat({ spots, listings, photos, left, bestId, unchecked = 0 }: {
    spots: Spot[]; listings: PricedListing[]; photos: CheckedPhoto[]; left?: Left; bestId?: string | null; unchecked?: number;
}) {
    const section = useRef<HTMLElement>(null);
    const copies = useMemo(() => keptCopies(photos, listings, spots), [photos, listings, spots]);
    const { placed, arriving } = useLandings(copies, spots.length, section);
    const winner = left ? null : bestId;
    const stacks = stackCopies(copies.filter(copy => placed.has(keyOf(copy))), spots.length, winner);
    const landed = stacks.map(stack => stack.filter(copy => keyOf(copy) !== arriving));
    const crowned = winner ? landed.map(stack => stack[0]).find(copy => copy?.id === winner) : undefined;
    const unquoted = landed.some(stack => stack[0]?.delivered === false);

    return <section ref={section} className={styles.section} data-finished={!left || undefined} aria-label="Cards to beat">
        <div className={styles.head}>
            <h4>Cards to beat</h4>
            <p>{!left ? unchecked > 0 ? `${unchecked.toLocaleString("en-US")} not checked` : unquoted ? "+ ship means shipping is unknown" : "Prices include shipping"
                : left.count > 0 ? <><CardBack className={styles.miniBack} />{left.count.toLocaleString("en-US")} {left.label}</> : "Picking the best deal"}</p>
        </div>
        <div className={styles.table}>
            {left && <div className={styles.deck} data-empty={left.count === 0 || undefined} aria-hidden="true">
                <span className={styles.pile}>{Array.from({ length: Math.min(4, Math.ceil(left.count / 8)) }, (_, i) => <CardBack key={i} style={{ "--i": i } as CSSProperties} />)}</span>
                <strong>{left.count.toLocaleString("en-US")}</strong><span>{left.label}</span>
            </div>}
            <ul className={styles.spots} data-count={spots.length} style={{ "--spots": spots.length } as CSSProperties}>
                {spots.map(({ name }, index) => {
                    const stack = stacks[index]!, lead = landed[index]![0], count = landed[index]!.length;
                    const won = crowned !== undefined && lead === crowned, beaten = !won && isBeaten(landed, index);
                    const flying = stack.findIndex(copy => keyOf(copy) === arriving);
                    // The copy in flight is always drawn, even when it lands deeper than the stack shows.
                    const drawn = stack.filter((_, i) => i < BEHIND + 2 || i === flying);
                    return <li key={name} className={styles.place} data-arriving={flying >= 0 || undefined} data-won={won || undefined}>
                        <article className={styles.spot} data-won={won || undefined} data-beaten={beaten || undefined}>
                            {won && <span className={styles.crown}>✓ Best deal</span>}
                            <h5>{name}</h5>
                            <span className={styles.stack}>
                                <span className={styles.empty} />
                                {drawn.map((copy, i) => <img key={copy.id} data-copy={keyOf(copy)} data-lead={i === 0 || undefined} src={copy.image} srcSet={`${copy.image} 170w, ${largerPhoto(copy.image)} 375w`} sizes="(max-width: 40rem) 56px, 116px"
                                    alt="" decoding="async" referrerPolicy="no-referrer" onError={event => fallBack(event.currentTarget, copy.image)}
                                    style={{ "--i": Math.min(i, BEHIND + 1), zIndex: Math.max(0, 9 - i), ...(i > BEHIND && keyOf(copy) !== arriving && { opacity: 0 }) } as CSSProperties} />)}
                                {won && <span className={styles.sheen} />}
                            </span>
                            <div className={styles.facts}>{lead ? <>
                                <span className={styles.total}><Price value={lead.price} />{!lead.delivered && <small>+ ship</small>}</span>
                                <span className={styles.count}>{count === 1 ? "1 copy" : <><span className={styles.wide}>{won ? "Best" : "Cheapest"} of {count}</span><span className={styles.narrow}>{count} copies</span></>}</span>
                                <Note lead={lead} beaten={beaten} crowned={won ? undefined : crowned} />
                            </> : <span className={styles.count}>None {left ? "yet" : "found"}</span>}</div>
                        </article>
                    </li>;
                })}
            </ul>
        </div>
    </section>;
}

/** Why this spot didn't win, in a few words. The gap needs two delivered prices. */
function Note({ lead, beaten, crowned }: { lead: Copy; beaten: boolean; crowned?: Copy }) {
    if (beaten) return <span key="beaten" className={styles.note}>A better card costs less</span>;
    if (!crowned?.delivered || !lead.delivered) return null;
    const gap = Math.round((lead.price - crowned.price) * 100) / 100, better = lead.spot < crowned.spot;
    return <span key="gap" className={styles.note}>{gap === 0 ? "Same price" : `${money(Math.abs(gap))} ${gap > 0 ? "more" : "less"}`}<span className={styles.wide}>, {better ? "better card" : "more worn"}</span></span>;
}
