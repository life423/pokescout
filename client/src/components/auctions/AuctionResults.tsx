import { useEffect, useState, type ReactNode } from "react";
import { mostRoomFirst, pastWorth, stillLower } from "../../../../shared/auctions/room.ts";
import { AUCTION_REVIEW_LIMIT, type AuctionCard, type AuctionWindow } from "../../../../shared/auctions/types.ts";
import { CONDITION_NAMES } from "../../../../shared/photo-grade.ts";
import { armSnipe, previewSnipe } from "../../api.ts";
import { SNIPER_SHOWN } from "../../sniper/shown.ts";
import type { AuctionRunState } from "./useAuctionRun.ts";
import { displayBid, endingSoon, endsAt, money, readableCondition, submittedCard, supportedForecast, timeLeft, wholeDollars } from "./format.ts";
import { auctionView } from "./view.ts";
import { WindowPicker } from "./WindowPicker.tsx";
import styles from "./AuctionResults.module.css";

export interface AuctionResultsProps {
    state: AuctionRunState;
    /** The card as the person searched it, e.g. "Dark Charizard 4/82, any condition". */
    cardLabel: string;
    onWindowChange(windowHours: AuctionWindow): void;
    onRetry(): void;
    /** Checks the next auctions in the same hours and adds them to the list. */
    onCheckMore(): void;
    onBuyNow(): void;
    /** The buttons under each auction. Defaults to Open on eBay, plus Remind me while the sniper is shown. */
    renderActions?: (auction: AuctionCard) => ReactNode;
}

const days = (count: number) => `${count} ${count === 1 ? "day" : "days"}`;

/** The time now by the server's clock, looked at again whenever an auction or a bid reading runs out. */
function useAuctionClock(auctions: AuctionCard[], offset: number) {
    const [tick, setTick] = useState(Date.now);
    useEffect(() => {
        const now = Date.now() + offset;
        const deadlines = auctions.flatMap(a => [Date.parse(a.endTime), Date.parse(a.evidence?.quoteAt ?? "") + 300_001]);
        const next = Math.min(now + 15_000, ...deadlines.filter(time => time > now));
        const update = () => setTick(Date.now());
        const timer = setTimeout(update, next - now);
        document.addEventListener("visibilitychange", update);
        return () => { clearTimeout(timer); document.removeEventListener("visibilitychange", update); };
    }, [auctions, offset, tick]);
    return Date.now() + offset;
}

export function AuctionResults({ state, cardLabel, onWindowChange, onRetry, onCheckMore, onBuyNow, renderActions = auction => <DefaultActions auction={auction} /> }: AuctionResultsProps) {
    const now = useAuctionClock(state.auctions, state.clockOffset ?? 0);
    const hours = state.request?.windowHours ?? 10;
    const view = auctionView(state, now);
    const working = view === "working";
    const [order, setOrder] = useState<AuctionOrder>("best");
    const running = state.auctions.filter(auction => Date.parse(auction.endTime) > now);
    const matches = running.filter(auction => !auction.oneLower);
    const live = order === "best" ? mostRoomFirst(matches, now) : matches;
    const lower = mostRoomFirst(running.filter(auction => auction.oneLower && stillLower(auction, now)), now);
    const overpriced = live.length > 0 && live.every(pastWorth);
    const ended = state.auctions.length > 0 && !running.length;
    const found = state.found ?? state.total;
    const reference = state.market;
    // A search that adds to the list reports under it, beside the button that started it.
    const adding = !!state.earlier;
    const batch = Math.min(state.left ?? 0, AUCTION_REVIEW_LIMIT);
    const notices = <>
        {working && <div className={styles.progress} role="status">
            <strong>{adding ? "Checking more auctions" : found ? "Reviewing auction listings" : "Finding auctions on eBay"}</strong>
            {adding ? state.total > 0 && <span>{state.completedSlots ?? 0} of {state.total} checked</span>
                : found > 0 && <span>{found} shortlisted · {live.length} shown so far</span>}
            <progress aria-label="Checking listings" max={Math.max(1, state.total)} value={state.total ? state.completedSlots ?? 0 : undefined} />
        </div>}
        {(view === "error" || view === "stopped") && <div className={styles.warning} role="alert">
            <h3>{state.error?.code === "NO_SEARCHES_LEFT" ? "No searches left right now"
                : state.stopped === "ebay-limit" ? "Listing checks reached their limit"
                : "The auction search stopped early"}</h3>
            <p>{state.error?.message ?? (state.stopped === "spending-limit" ? "This search reached its checking limit."
                : "Some listings could not be checked. Try again later.")}</p>
            {state.error?.code !== "NO_SEARCHES_LEFT" && state.error?.code !== "INPUT" &&
                <button type="button" className={styles.secondary} onClick={adding ? onCheckMore : onRetry}>Try again</button>}
        </div>}
    </>;
    const more = <>
        {adding && notices}
        {view !== "stopped" && view !== "error" && !working && batch > 0 && <div className={styles.more}>
            <button type="button" className={styles.secondary} onClick={onCheckMore}>Check {batch} more</button>
            <p>{state.left} more {state.left === 1 ? "auction ends" : "auctions end"} in the next {hours} {hours === 1 ? "hour" : "hours"}</p>
        </div>}
    </>;
    return <section className={styles.auctions} aria-labelledby="auctions-heading">
        <header className={styles.head}>
            <div>
                <h2 id="auctions-heading" tabIndex={-1}>Auctions ending soon</h2>
                <p>{state.request ? submittedCard(state.request) : cardLabel}</p>
            </div>
            <WindowPicker hours={hours} working={working} onChange={onWindowChange} />
        </header>
        {!adding && notices}
        {(view === "none" || view === "results" && !live.length) && <div className={styles.empty}>
            <h3>{ended ? "The auctions shown here have ended" : "No matching auctions to show"}</h3>
            {state.nextEndTime && Date.parse(state.nextEndTime) > now && <p>The next auction we found ends {endsAt(state.nextEndTime, now)}.</p>}
            <div className={styles.actions}>
                {hours < 12 && <button type="button" className={styles.primary} onClick={() => onWindowChange(12)}>Look 12 hours out</button>}
                <button type="button" className={styles.secondary} onClick={onBuyNow}>See Buy now copies</button>
            </div>
        </div>}
        {!live.length && !lower.length && more}
        {(!working || adding) && (live.length > 0 || state.status === "done" && found > 0) &&
            <p className={styles.total} aria-live="polite">{found >= live.length && `${found} shortlisted · `}
                {(state.status === "done" || adding) && `${state.checked} photo-checked · `}{live.length} shown</p>}
        {live.length > 0 && <>
            {overpriced && <p className={styles.past}>{live.length > 1 ? "Every auction here already costs" : "This auction already costs"} more than the card is worth, with shipping.</p>}
            {live.length > 1 && <div className={`${styles.windows} ${styles.order}`} role="group" aria-label="Order">
                {ORDERS.map(([value, label]) => <button key={value} type="button" aria-pressed={order === value} onClick={() => setOrder(value)}>{label}</button>)}
            </div>}
            <ul className={styles.list}>
                {live.map(auction => <li key={auction.id}><AuctionTile auction={auction} now={now} actions={renderActions(auction)} /></li>)}
            </ul>
            {more}
            <details className={styles.method}>
                <summary>About these estimates</summary>
                <p>We compare sales for the same printing and condition or slab grade. Mint uses the Near Mint sales group.</p>
                <p>Best first compares what each copy is worth in its condition with what it will likely cost with shipping.</p>
                <p>The estimated close is a forecast before shipping, independent of the bid. The range shows model uncertainty. Neither sets the value of an individual copy.</p>
                {reference && reference.price !== null && reference.price > 0 && <p>Sales reference for {reference.label} · {money(reference.price)} from {reference.salesUsed} {reference.salesUsed === 1 ? "sale" : "sales"}
                    {reference.windowDays ? ` in the last ${days(reference.windowDays)}` : ""}.</p>}
                <p>Bids are snapshots. Confirm the latest amount and shipping on eBay.</p>
            </details>
        </>}
        {lower.length > 0 && <>
            <h3 id="auctions-lower" className={styles.lower}>Worth a closer look, one condition lower</h3>
            <ul className={styles.list} aria-labelledby="auctions-lower">
                {lower.map(auction => <li key={auction.id}><AuctionTile auction={auction} now={now} actions={renderActions(auction)} /></li>)}
            </ul>
            {!live.length && more}
        </>}
    </section>;
}

type AuctionOrder = "best" | "soonest";
const ORDERS: readonly (readonly [AuctionOrder, string])[] = [["best", "Best first"], ["soonest", "Soonest first"]];

function Forecast({ auction, bid }: { auction: AuctionCard; bid: ReturnType<typeof displayBid> }) {
    const forecast = supportedForecast(auction);
    const evidence = auction.evidence;
    const nextLabel = evidence?.nextSource === "calculated" ? "Estimated next bid" : "Next bid";
    const reason = evidence?.forecast === "printing" ? "Printing not stated"
        : evidence?.forecast === "unlinked" ? "No sales link for this printing"
        : evidence?.forecast === "lookup-failed" ? "Sales lookup failed"
        : evidence?.forecast === "insufficient" ? "Too few matching sales" : "Matching price data unavailable";
    return <div className={styles.forecast}>
        <span>Estimated close</span>
        {forecast ? <>
            <strong className={styles.price}>{wholeDollars(forecast.amount)}</strong>
            {forecast.range && <span>Range {wholeDollars(forecast.range.low)}–{wholeDollars(forecast.range.high)}</span>}
            <span>{evidence?.salesUsed} sales{evidence?.windowDays ? ` in ${days(evidence.windowDays)}` : ""}</span>
            <span>Before shipping</span>
            {!!auction.worth && <span>Worth <b>{wholeDollars(auction.worth)}</b></span>}
            {!bid.status && (bid.next ?? bid.amount ?? 0) > forecast.amount &&
                <span className={styles.caution}>{bid.next ? nextLabel : bid.label} exceeds forecast</span>}
        </> : <><strong>No estimate</strong><span>{reason}</span></>}
    </div>;
}

function AuctionTile({ auction, now, actions }: { auction: AuctionCard; now: number; actions: ReactNode }) {
    const [failed, setFailed] = useState<string | null>(null);
    const evidence = auction.evidence;
    const bid = displayBid(auction, now);
    const source = evidence?.nextSource;
    const raw = evidence?.photoCondition ?? (Object.hasOwn(CONDITION_NAMES, auction.grade) ? auction.grade : null);
    return <article className={styles.card} aria-label={auction.title}>
        <div className={styles.picture}>
            {auction.image?.startsWith("https://") && failed !== auction.image
                ? <img src={auction.image} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(auction.image)} />
                : <span>Photo unavailable</span>}
        </div>
        <div className={styles.identity}>
            <div className={styles.meta}>
                <time dateTime={auction.endTime} className={endingSoon(auction.endTime, now) ? styles.caution : undefined}>
                    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                        <circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2" />
                    </svg>{timeLeft(auction.endTime, now)}
                </time>
                <span>Ends {endsAt(auction.endTime, now)}</span>
            </div>
            <h3>{auction.title}</h3>
            <dl className={styles.conditions}>
                <div><dt>{raw ? "Condition" : "Slab grade"}</dt><dd>{raw ? readableCondition(raw) : auction.grade}</dd></div>
                {evidence?.sellerCondition && <div><dt>Seller says</dt><dd>{readableCondition(evidence.sellerCondition)}</dd></div>}
            </dl>
            {auction.seller && <p>{auction.seller}{auction.sellerFeedback !== null ? ` · ${auction.sellerFeedback}% feedback` : ""}</p>}
        </div>
        <div className={styles.quote}>
            <span>{bid.label}</span>
            <strong className={bid.amount === null ? undefined : styles.price}>{bid.amount === null ? "Unavailable" : money(bid.amount)}</strong>
            {bid.count !== null && <span>{bid.count === 0 ? "No bids yet" : `${bid.count} ${bid.count === 1 ? "bid" : "bids"}`}</span>}
            {bid.next !== null && <span>{source === "listing" ? "Next bid" : "Est. next bid"} {money(bid.next)}</span>}
            <span>Shipping <b>{auction.shipping === null ? "Not listed" : auction.shipping === 0 ? "Free" : money(auction.shipping)}</b></span>
            {bid.status && <span className={styles.caution}>{bid.status}</span>}
        </div>
        <Forecast auction={auction} bid={bid} />
        <div className={styles.actions}>{actions}</div>
    </article>;
}

/** Open on eBay, and while the sniper is shown a reminder before the auction ends (its reminder mode; never a bid). */
export function DefaultActions({ auction }: { auction: AuctionCard }) {
    const [reminder, setReminder] = useState<"idle" | "saving" | "saved" | "failed">("idle");
    const reminderLabel = { idle: "Remind me", saving: "Saving…", saved: "Reminder set", failed: "Try again" }[reminder];
    async function remind() {
        setReminder("saving");
        try {
            const { quote } = await previewSnipe(auction.url, "reminder");
            await armSnipe(quote, "reminder", supportedForecast(auction)?.amount ?? auction.nextBid);
            setReminder("saved");
        } catch { setReminder("failed"); }
    }
    return <>
        <a className={styles.primary} href={auction.url} target="_blank" rel="noopener noreferrer" aria-label={`Open on eBay · ${auction.title}`}>Open on eBay</a>
        {SNIPER_SHOWN && <button type="button" className={styles.secondary} onClick={remind} disabled={reminder === "saving" || reminder === "saved"} aria-live="polite"
            aria-label={`${reminderLabel} · ${auction.title}`}>
            {reminderLabel}
        </button>}
    </>;
}
