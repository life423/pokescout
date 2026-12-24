import { useState } from "react";
import { planned, type FlipOrder } from "../../../../shared/calculators/flip.ts";
import { bestCards, nearMisses, type CardFlips, type FlipMarket, type FlipSettings } from "../../../../shared/calculators/market.ts";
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

function Row({ entry, rank, fresh = false, onOpen }: { entry: CardFlips; rank: number; /** Says when the copy was listed. */ fresh?: boolean; onOpen: (id: string) => void }) {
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
export interface Continue { onAgain: () => void; onMore: () => void; pricing: "idle" | "loading" | "error" }

/** When eBay was read, and how much of what's for sale has been priced. */
export function Checked({ market: { searchedAt, coverage }, onAgain }: { market: FlipMarket; onAgain: () => void }) {
    if (!searchedAt) return null;
    const { priced = 0, cards = 0, uncheckedCopies = 0 } = coverage ?? {};
    return <p className={styles.checked}>
        {priced < cards && <span>{priced} of {cards} cards priced, likeliest flips first.</span>}
        {uncheckedCopies > 0 && <span>{uncheckedCopies} cheap {uncheckedCopies === 1 ? "copy still needs" : "copies still need"} a photo check.</span>}
        <span>Checked at {clock(searchedAt)}.</span>
        <button type="button" className={styles.link} onClick={onAgain}>Search again</button>
    </p>;
}
export function More({ coverage, pricing, onMore }: Pick<FlipMarket, "coverage"> & Pick<Continue, "pricing" | "onMore">) {
    if (!coverage) return null;
    const { next } = coverage, busy = pricing === "loading";
    return <div className={styles.more}>
        <button type="button" className={styles.secondary} aria-disabled={busy} onClick={() => { if (!busy) onMore(); }}>{next ? `Price ${next} more card${next === 1 ? "" : "s"}` : "Check more copies"}</button>
        <p role="status">{busy ? `${next ? "Pricing" : "Checking"} now. This can take a minute.` : pricing === "error" ? "That didn't finish. Try again in a minute." : ""}</p>
    </div>;
}

export function FlipResults({ market, entries, settings, onOpen, ...carryOn }: { market: FlipMarket; entries: CardFlips[]; settings: FlipSettings; onGoals?: () => void; onOpen: (id: string) => void } & Continue) {
    const [order, setOrder] = useState<FlipOrder>("profit");
    const flips = bestCards(entries, order);
    if (!flips.length) return <NoFlips market={market} entries={entries} settings={settings} onOpen={onOpen} {...carryOn} />;
    const { label, coverage } = market, rest = flips.slice(1), firstOffer = rest.findIndex(entry => entry.best!.verdict === "offer");
    // The offers get their own heading, unless the best flip is an offer too and so is everything after it.
    const split = firstOffer >= 0 && flips[0].best!.verdict === "buy" ? firstOffer : rest.length;
    const list = (from: number, to: number) => <ol className={styles.rows}>{rest.slice(from, to).map((entry, index) => <Row key={entry.card.id} entry={entry} rank={from + index + 2} onOpen={onOpen} />)}</ol>;
    return <>
        <div className={styles.titleRow}><div><p className={styles.section}>Flip a card</p><h1 tabIndex={-1}>{flips.length} flip{flips.length === 1 ? "" : "s"} in {label}</h1></div></div>
        <Checked market={market} onAgain={carryOn.onAgain} />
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

function NoFlips({ market, entries, settings, ...carryOn }: Parameters<typeof FlipResults>[0]) {
    const { label, coverage } = market;
    const { minProfitCents, minReturn, sellWithinDays } = settings.targets;
    const near = nearMisses(entries, settings);
    const closest = near.length === 0 ? "" : near.length === 1 ? " This one is the closest." : ` These ${near.length === 2 ? "two" : "three"} are the closest.`;
    return <>
        <div className={styles.empty}>
            <div><p className={styles.section}>Flip a card</p><h1 tabIndex={-1}>No flips in {label} {coverage ? "so far" : "today"}</h1></div>
            <p className={styles.lead}>{coverage?.priced === 0 ? "Time ran out before any card was priced. What's for sale is saved, so you can carry on from here."
                : <>Nothing {coverage ? "checked so far" : "for sale right now"} makes {dollars(minProfitCents)} and {wholePercent(minReturn)} within {wait(sellWithinDays)}, after fees, tax and postage.{closest}</>}</p>
            <Checked market={market} onAgain={carryOn.onAgain} />
            <More coverage={coverage} {...carryOn} />
        </div>
        {near.length > 0 && <section aria-label="Watch targets">
            <h3>Watch targets</h3>
            <p className={styles.note}>These are close, but nothing for sale today is a flip. No buy links until a copy meets your goals.</p>
            <ol className={styles.near}>{near.map(({ entry, cheapestCents, limitCents }) => <li key={entry.card.id}>
            <div className={styles.nearCard}>
                <Art card={entry.card} />
                <span className={styles.nearText}>
                    <b>{entry.card.name}</b>
                    <span className={styles.sub}>{entry.card.number} <Condition card={entry.card} /></span>
                    <span className={styles.nearLimit}>Buy it at <strong>{dollars(limitCents)}</strong> or less</span>
                    <span className={styles.fact}><span>Cheapest now</span> <b>{dollars(cheapestCents)}</b></span>
                    <span className={styles.fact}><span>Resells for</span> <b>{dollars(entry.card.resale!.cents)}</b></span>
                </span>
            </div>
        </li>)}</ol></section>}
    </>;
}
