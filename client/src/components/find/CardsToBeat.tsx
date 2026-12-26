import { useMemo, useRef, type CSSProperties } from "react";
import { compare, copyLabel, isBeaten, keptCopies, spotTone, stackCopies, type Copy, type Left, type Spot } from "./cards-to-beat.ts";
import type { CheckedPhoto, PricedListing } from "./search-progress-view.ts";
import { fallBack, largerPhoto } from "./listing-photo.ts";
import { usePhone } from "../../phone.ts";
import { Price, keyOf, takeoff, useLandings, type Fly } from "./card-landing.tsx";
import { CardBack } from "../common/CardBack.tsx";
import { ConditionMark } from "../common/ConditionMark.tsx";
import { BeatStatus } from "./BeatStatus.tsx";
import { CardRing } from "./CardRing.tsx";
import { LeaderFacts, type LeaderAbout } from "./LeaderFacts.tsx";
import styles from "./CardsToBeat.module.css";

// Cards to beat: one spot per condition, held by its cheapest checked copy. A cheaper copy flies in and takes the spot;
// the rest stack behind it. Spots are only leaders so far. The mint crown waits until every listing is checked.
/** Copies shown behind the leader. One more is drawn invisibly, so a copy pushed off the back fades out. */
const BEHIND = 3;
/** Lifts the checked photo out of the row above and sets it down on its spot: on top when it leads, else around the back. */
const fly: Fly = (section, target, id) => {
    const box = target.parentElement!.getBoundingClientRect(), leads = target.dataset.lead !== undefined, { from, seen, source } = takeoff(section, id);
    const start = from ? { x: from.left + from.width / 2 - box.left - box.width / 2, y: from.top + from.height / 2 - box.top - box.height / 2, scale: from.width / box.width }
        : { x: 0, y: -box.height * .6, scale: .9 };
    const at = (x: number, y: number) => `${x}px ${y}px`, tilt = start.x > 0 ? -5 : 5;
    const lift: Keyframe[] = [{ translate: at(start.x, start.y), scale: start.scale, rotate: "0deg", opacity: seen ? 1 : 0, filter: "none", zIndex: 20, easing: "ease-out" },
        { offset: .16, translate: at(start.x, start.y - 10), scale: start.scale * 1.08, rotate: `${tilt / 2}deg`, opacity: 1, filter: "none", zIndex: 20, easing: "cubic-bezier(.5,0,.2,1)" }];
    const over = { translate: at(14, -box.height * .52), scale: .96, rotate: "7deg", filter: "none" };
    const card = target.animate(leads
        ? [...lift, { offset: .8, translate: "0px -6px", scale: 1.06, rotate: `${tilt / 4}deg`, zIndex: 20, easing: "cubic-bezier(.3,0,.3,1)" }, { zIndex: 20 }]
        // Not the cheapest: it rises over the stack, passes behind it and drops into place.
        : [...lift, { ...over, offset: .62, zIndex: 20, easing: "ease-in-out" }, { ...over, offset: .63, zIndex: 0, easing: "cubic-bezier(.3,0,.2,1)" }, { zIndex: 0 }],
    { duration: leads ? 640 : 760, id: "card-landing" });
    return { card, source };
};

/** left: what is still unchecked while the search runs; leave it out once the search is over and bestId names its winner.
 * unchecked: listings a finished search never reached. notWorthOpening: those it left alone because they couldn't win. onOpen: shows the listing of the copy that was tapped. */
export interface CardsToBeatProps { spots: Spot[]; listings: PricedListing[]; photos: CheckedPhoto[]; left?: Left; bestId?: string | null; /** The copy ahead while the search still runs. */ leadingId?: string; unchecked?: number; notWorthOpening?: number; onOpen?: (id: string) => void;
    /** A search with one spot has room to say more about its leader. */ about?: LeaderAbout }

/** Phones have no room for several stacks side by side, so there they turn on a ring. */
export function CardsToBeat(props: CardsToBeatProps) {
    const phone = usePhone();
    return phone && props.spots.length > 1 ? <CardRing {...props} /> : <SpotRow {...props} />;
}

function SpotRow({ spots, listings, photos, left, bestId, leadingId, unchecked = 0, notWorthOpening = 0, onOpen, about }: CardsToBeatProps) {
    const section = useRef<HTMLElement>(null);
    const copies = useMemo(() => keptCopies(photos, listings, spots), [photos, listings, spots]);
    const { placed, arriving } = useLandings(copies, spots.length, section, fly);
    const winner = left ? null : bestId;
    const stacks = stackCopies(copies.filter(copy => placed.has(keyOf(copy))), spots.length, winner);
    const landed = stacks.map(stack => stack.filter(copy => keyOf(copy) !== arriving));
    const crowned = winner ? landed.map(stack => stack[0]).find(copy => copy?.id === winner) : undefined;
    const unquoted = landed.some(stack => stack[0]?.delivered === false);

    return <section ref={section} className={styles.section} data-finished={!left || undefined} aria-label="Cards to beat">
        <div className={styles.head}>
            <h4>Cards to beat</h4>
            <p><BeatStatus left={left} unchecked={unchecked} notWorthOpening={notWorthOpening} unquoted={unquoted} back={styles.miniBack} /></p>
        </div>
        <div className={styles.table}>
            {left && <div className={styles.deck} data-empty={left.count === 0 || undefined} aria-hidden="true">
                <span className={styles.pile}>{Array.from({ length: Math.min(4, Math.ceil(left.count / 8)) }, (_, i) => <CardBack key={i} style={{ "--i": i } as CSSProperties} />)}</span>
                <strong>{left.count.toLocaleString("en-US")}</strong><span>{left.label}</span>
            </div>}
            <ul className={styles.spots} data-count={spots.length} data-about={about && spots.length === 1 || undefined} style={{ "--spots": spots.length } as CSSProperties}>
                {spots.map((place, index) => {
                    const { name } = place, tone = spotTone(place);
                    const stack = stacks[index]!, lead = landed[index]![0], count = landed[index]!.length;
                    const won = crowned !== undefined && lead === crowned, ahead = Boolean(left && leadingId && lead?.id === leadingId), beaten = !won && isBeaten(landed, index);
                    const flying = stack.findIndex(copy => keyOf(copy) === arriving);
                    // The copy in flight is always drawn, even when it lands deeper than the stack shows.
                    const drawn = stack.filter((_, i) => i < BEHIND + 2 || i === flying);
                    return <li key={name} className={styles.place} data-arriving={flying >= 0 || undefined} data-won={won || undefined}>
                        <article className={styles.spot} data-tone={tone} data-won={won || undefined} data-ahead={ahead || undefined} data-beaten={beaten || undefined}>
                            {won ? <span className={styles.crown}>✓ Best pick</span> : ahead && <span className={styles.ahead}>Leading</span>}
                            <h5><span>{name}</span><ConditionMark condition={tone} /></h5>
                            <span className={styles.stack}>
                                <span className={styles.empty} />
                                {drawn.map((copy, i) => <img key={copy.id} data-copy={keyOf(copy)} data-lead={i === 0 || undefined} src={copy.image} srcSet={`${copy.image} 170w, ${largerPhoto(copy.image)} 375w`} sizes="(max-width: 40rem) 56px, 116px"
                                    alt="" decoding="async" referrerPolicy="no-referrer" onError={event => fallBack(event.currentTarget, copy.image)}
                                    style={{ "--i": Math.min(i, BEHIND + 1), zIndex: Math.max(0, 9 - i), ...(i > BEHIND && keyOf(copy) !== arriving && { opacity: 0 }) } as CSSProperties} />)}
                                {won && <span className={styles.sheen} />}
                            </span>
                            <div className={styles.facts}>{lead ? <>
                                <span className={styles.total}><Price className={styles.price} value={lead.price} />{!lead.delivered && <small>+ ship</small>}</span>
                                <span className={styles.count}>{count === 1 ? "1 copy" : <><span className={styles.wide}>{won ? "Best" : "Cheapest"} of {count}</span><span className={styles.narrow}>{count} copies</span></>}</span>
                                {beaten ? <span key="beaten" className={styles.note}>Better condition costs less</span> : !won && <Note lead={lead} crowned={crowned} />}
                            </> : <span className={styles.count}>None {left ? "yet" : "found"}</span>}</div>
                            {lead && about && spots.length === 1 && <LeaderFacts about={about} spot={spots[0]!} copies={landed[0]!} />}
                            {lead && onOpen && <button type="button" className={styles.open} aria-label={copyLabel(spots[index]!, lead)} onClick={() => onOpen(lead.id)} />}
                        </article>
                    </li>;
                })}
            </ul>
        </div>
    </section>;
}

/** How this spot's leader compares with the winner. */
function Note({ lead, crowned }: { lead: Copy; crowned?: Copy }) {
    const gap = crowned && compare(lead, crowned);
    return gap ? <span key="gap" className={styles.note}>{gap.price}<span className={styles.wide}>, {gap.condition}</span></span> : null;
}
