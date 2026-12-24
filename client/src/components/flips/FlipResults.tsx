import { useRef, useState } from "react";
import { planned, type FlipOrder } from "../../../../shared/calculators/flip.ts";
import { bestCards, type CardFlips, type FlipMarket, type FlipSettings } from "../../../../shared/calculators/market.ts";
import { HUNT_SEARCHES } from "./hunt.ts";
import { ago, clock, days, dollars, signed, wait, wholePercent } from "./format.ts";
import { Art, Condition, EbayLink, Estimated, Icon, Split } from "./parts.tsx";
import styles from "./Flips.module.css";

const ORDERS: { value: FlipOrder; label: string }[] = [{ value: "profit", label: "Most profit" }, { value: "return", label: "Best return" }, { value: "fastest", label: "Fastest" }];

/** What to pay for the card's best copy, with shipping, and what that makes. */
function plan(entry: CardFlips) {
    const best = entry.best!, { payCents, profitCents, returnRate } = planned(best);
    const listing = entry.card.listings.find(copy => copy.itemId === best.copy.itemId)!;
    return { best, listedAt: listing.listedAt, offer: best.verdict === "offer", payCents, profitCents, returnRate, shippingCents: best.purchase.shippingCents, deliveredCents: payCents + best.purchase.shippingCents,
        url: listing.url };
}
const shippingText = (cents: number) => cents ? "with shipping" : "free shipping";

function Hero({ entry, onOpen }: { entry: CardFlips; onOpen: (id: string) => void }) {
    const { card } = entry, { best, offer, payCents, shippingCents, deliveredCents, profitCents, returnRate, url } = plan(entry);
    return <section className={styles.hero} aria-label="Best flip">
        <Art card={card} className={styles.heroArt} />
        <div className={styles.heroHead}>
            <p className={styles.eyebrow}>{offer ? "Best flip, with an offer" : "Best flip"}</p>
            <h2>{card.name}</h2>
            <p className={styles.sub}>{card.set} · {card.number} <Condition card={card} /></p>
        </div>
        <div className={styles.heroBody}>
            <p className={styles.make}><b>Make {dollars(profitCents)}</b><span>{wholePercent(returnRate)} return on what you pay</span></p>
            <div className={styles.trade}>
                <p><small>{offer ? "Offer" : "Buy now for"}</small><b>{dollars(offer ? payCents : deliveredCents)}</b><span>{offer && shippingCents ? `plus ${dollars(shippingCents)} shipping` : shippingCents ? "shipping included" : "free shipping"}</span></p>
                <Icon name="next" size={26} />
                <p><small>Resell for</small><b>{dollars(best.sale.saleCents)}</b><span>sells in about {days(best.daysToSell!)}</span></p>
            </div>
            <Split legend amounts={{ payCents: best.sale.keepCents - profitCents, feeCents: best.sale.feeCents, shipOutCents: best.sale.shipOutCents, profitCents }} />
            {entry.limitCents !== null && <p className={styles.limit}>Worth buying up to <b>{dollars(entry.limitCents)}</b> with shipping <Estimated entry={entry} /></p>}
            <div className={styles.actions}><EbayLink url={url} /><button type="button" className={styles.secondary} onClick={() => onOpen(card.id)}>See every copy</button></div>
        </div>
    </section>;
}

function Row({ entry, rank, fresh = false, onOpen }: { entry: CardFlips; /** Left out while more flips may still come. */ rank?: number; /** Says when the copy was listed. */ fresh?: boolean; onOpen: (id: string) => void }) {
    const { card } = entry, { best, listedAt, offer, payCents, shippingCents, deliveredCents, profitCents, returnRate } = plan(entry);
    const pay = dollars(offer ? payCents : deliveredCents);
    return <li><button type="button" className={styles.row} data-card={card.id} onClick={() => onOpen(card.id)}>
        <span className={styles.rank}>{rank}</span>
        <Art card={card} />
        <span className={styles.who}>
            <b>{card.name}</b>
            <span>{card.number} <Condition card={card} /></span>
            <span className={styles.tradeLine}>{offer ? "Offer" : "Buy"} <b>{pay}</b>, sell <b>{dollars(best.sale.saleCents)}</b> <Estimated entry={entry} /></span>
            {fresh && listedAt && <span className={styles.listed}>Listed {ago(listedAt)}</span>}
        </span>
        <span className={styles.cell} data-wide><b>{pay}</b><small>{offer ? shippingCents ? `offer, plus ${dollars(shippingCents)} shipping` : "offer, free shipping" : shippingText(shippingCents)}</small></span>
        <span className={styles.cell} data-wide><b>{entry.limitCents === null ? "" : dollars(entry.limitCents)}</b></span>
        <span className={styles.cell} data-wide><b>{dollars(best.sale.saleCents)}</b><Estimated entry={entry} /></span>
        <span className={styles.cell} data-wide><b>{days(best.daysToSell!)}</b></span>
        <span className={styles.cell} data-profit><b>{signed(profitCents)}</b><small>{wholePercent(returnRate)} return</small></span>
        <Icon name="next" />
    </button></li>;
}

/** How the page carries on from an answer: search again, or price the cards it hasn't got to. */
export interface Continue { onAgain: () => void; onMore: () => void; pricing: "idle" | "loading" | "error"; hunt: Hunt; onLook: () => void; onStop: () => void }

/** Where "Keep looking" is: how many searches it has finished, or the batch to carry on from. */
export interface Hunt { state: "idle" | "looking" | "paused" | "finished" | "error"; done?: number; next?: number }
export function KeepLooking({ hunt: { state, done = 0 }, onLook, onStop }: Pick<Continue, "hunt" | "onLook" | "onStop">) {
    const looking = state === "looking";
    return <div className={styles.more}>
        {looking ? <button type="button" className={styles.secondary} onClick={onStop}>Stop</button>
            : state !== "finished" && <button type="button" className={styles.primary} onClick={onLook}>Keep looking</button>}
        <p role="status">{looking ? `Checking fast-selling cards, search ${done + 1} of up to ${HUNT_SEARCHES}. Each takes about 40 seconds.`
            : state === "paused" ? "Still no flips after more fast-selling cards. You can keep going from here."
            : state === "finished" ? "Every fast-selling card has been checked. None is a flip right now."
            : state === "error" ? "That didn't finish. Try again in a minute." : `Runs up to ${HUNT_SEARCHES} searches of fast-selling cards, until one has a flip.`}</p>
    </div>;
}

/** When eBay was read. On a finished search `title` makes it the page's one line of heading, so the flips sit right under it. */
export function Checked({ market: { searchedAt, checked = 0 }, title, onAgain }: { market: FlipMarket; title?: string; onAgain: () => void }) {
    return <div className={styles.checked}>
        {title && <h1 tabIndex={-1}>{title}</h1>}
        {searchedAt && <><p>{title ? checked > 1 ? `${checked} checked` : "Checked" : checked > 1 ? `${checked} cards checked` : "Checked"} <span className={styles.when}>at {clock(searchedAt)}</span></p>
            <button type="button" className={styles.link} onClick={onAgain}>Search again</button></>}
    </div>;
}
/** How much of what's for sale has been priced, and the way to price more of it. */
export function More({ coverage, pricing, onMore }: Pick<FlipMarket, "coverage"> & Pick<Continue, "pricing" | "onMore">) {
    // While it runs, the bar at the top says how it's going.
    if (!coverage || pricing === "loading") return null;
    const { next, priced, cards, uncheckedCopies } = coverage;
    return <div className={styles.more}>
        <button type="button" className={styles.secondary} onClick={onMore}>{next ? `Price ${next} more card${next === 1 ? "" : "s"}` : "Check more copies"}</button>
        <p role="status">{pricing === "error" ? "That didn't finish. Try again in a minute." : <>
            {priced < cards && <span>{priced} of {cards} cards priced, likeliest flips first.</span>}
            {uncheckedCopies > 0 && <span> {uncheckedCopies} cheap {uncheckedCopies === 1 ? "copy still needs" : "copies still need"} a photo check.</span>}</>}</p>
    </div>;
}

export function FlipResults({ market, entries, settings, onOpen, ...carryOn }: { market: FlipMarket; entries: CardFlips[]; settings: FlipSettings; onOpen: (id: string) => void } & Continue) {
    const [order, setOrder] = useState<FlipOrder>("profit");
    const flips = bestCards(entries, order);
    if (!flips.length) return <NoFlips market={market} entries={entries} settings={settings} onOpen={onOpen} {...carryOn} />;
    const { label, coverage } = market, rest = flips.slice(1), firstOffer = rest.findIndex(entry => entry.best!.verdict === "offer");
    // The offers get their own heading, unless the best flip is an offer too and so is everything after it.
    const split = firstOffer >= 0 && flips[0].best!.verdict === "buy" ? firstOffer : rest.length;
    const list = (from: number, to: number) => <ol className={styles.rows}>{rest.slice(from, to).map((entry, index) => <Row key={entry.card.id} entry={entry} rank={from + index + 2} onOpen={onOpen} />)}</ol>;
    return <>
        <Checked market={market} title={`${flips.length} flip${flips.length === 1 ? "" : "s"} in ${label}`} onAgain={carryOn.onAgain} />
        <div className={styles.results}>
            <Hero entry={flips[0]} onOpen={onOpen} />
            {rest.length > 0 && <section aria-label="More flips">
                <div className={styles.listHead}><h3>More flips</h3>
                    <div className={styles.segment} role="group" aria-label="Sort by">{ORDERS.map(({ value, label }) => <button key={value} type="button" aria-pressed={order === value} onClick={() => setOrder(value)}>{label}</button>)}</div>
                </div>
                <Columns />
                {split > 0 && list(0, split)}
                {split < rest.length && <><div className={styles.group}><h4>Worth an offer</h4><p>Priced a little high, but the seller takes offers</p></div>{list(split, rest.length)}</>}
            </section>}
        </div>
        <More coverage={coverage} {...carryOn} />
    </>;
}

/** Flips as they pass every check, in the rows the finished page uses and in the order they arrived, so nothing moves. The best one is only named at the end. */
export function LandedFlips({ entries, onOpen }: { entries: CardFlips[]; onOpen: (id: string) => void }) {
    const arrived = useRef<string[]>([]), flips = bestCards(entries);
    for (const { card } of flips) if (!arrived.current.includes(card.id)) arrived.current.push(card.id);
    const landed = arrived.current.flatMap(id => flips.find(({ card }) => card.id === id) ?? []);
    return <section className={styles.landed} aria-label="Flips found so far">
        <p className={styles.srOnly} role="status">{landed.length > 0 && `${landed.length} flip${landed.length === 1 ? "" : "s"} found so far`}</p>
        {landed.length > 0 && <><Columns /><ol className={styles.rows}>{landed.map(entry => <Row key={entry.card.id} entry={entry} onOpen={onOpen} />)}</ol></>}
    </section>;
}

const Columns = () => <div className={styles.columns} aria-hidden="true"><span /><span /><span>Card</span><span>Buy for</span><span>Pay up to</span><span>Resell for</span><span>Sells in</span><span>You make</span><span /></div>;

/** What the watch for new listings has found, on the start page. */
export function NewFlips({ entries, watch, onOpen }: { entries: CardFlips[]; watch: { checkedAt: string; cards: number }; onOpen: (id: string) => void }) {
    const flips = bestCards(entries);
    return <section className={styles.fresh} aria-label="New flips">
        <h3>{flips.length ? "New flips" : "No new flips yet"}</h3>
        <p className={styles.note}>Watching {watch.cards} fast-selling cards for new listings. Last checked {ago(watch.checkedAt)}.</p>
        {flips.length > 0 && <><Columns /><ol className={styles.rows}>{flips.map((entry, index) => <Row key={entry.card.id} entry={entry} rank={index + 1} fresh onOpen={onOpen} />)}</ol></>}
    </section>;
}

/** Only flips lead to eBay, so an empty search says so and offers to look further instead of listing cards that lose money. */
function NoFlips({ market, settings, ...carryOn }: Parameters<typeof FlipResults>[0]) {
    const { label, coverage } = market;
    const { minProfitCents, minReturn, sellWithinDays } = settings.targets;
    return <div className={styles.empty}>
        <div><p className={styles.section}>Flip a card</p><h1 tabIndex={-1}>No flips in {label} {coverage ? "so far" : "today"}</h1></div>
        <p className={styles.lead}>{coverage?.priced === 0 ? "Time ran out before any card was priced. What's for sale is saved, so you can carry on from here."
            : `Nothing ${coverage ? "checked so far" : "for sale right now"} makes ${dollars(minProfitCents)} and ${wholePercent(minReturn)} within ${wait(sellWithinDays)}, after fees, tax and postage.`}</p>
        <KeepLooking {...carryOn} />
        {carryOn.hunt.state !== "looking" && <More coverage={coverage} {...carryOn} />}
        <Checked market={market} onAgain={carryOn.onAgain} />
    </div>;
}
