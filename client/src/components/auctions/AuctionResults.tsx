import { useEffect, useState, type ReactNode } from "react";
import type { AuctionCard, AuctionWindow } from "../../../../shared/auctions/types.ts";
import { AUCTION_FACTOR } from "../../../../shared/auctions/predict.ts";
import { armSnipe, previewSnipe } from "../../api.ts";
import type { AuctionRunState } from "./useAuctionRun.ts";
import { endingSoon, endsAt, money, timeLeft, wholeDollars } from "./format.ts";
import { auctionView } from "./view.ts";
import styles from "./AuctionResults.module.css";

export interface AuctionResultsProps {
    state: AuctionRunState;
    /** The card as the person searched it, e.g. "Dark Charizard 4/82, any condition". */
    cardLabel: string;
    onWindowChange(windowHours: AuctionWindow): void;
    onRetry(): void;
    onBuyNow(): void;
    /** The buttons under each auction. Defaults to Open on eBay and Remind me; the sniper adds Snipe it here. */
    renderActions?: (auction: AuctionCard) => ReactNode;
}

const GAP_PERCENT = Math.round((1 - AUCTION_FACTOR) * 100);

function useNow(intervalMs = 30_000) {
    const [now, setNow] = useState(() => Date.now());
    useEffect(() => { const timer = setInterval(() => setNow(Date.now()), intervalMs); return () => clearInterval(timer); }, [intervalMs]);
    return now;
}

export function AuctionResults({ state, cardLabel, onWindowChange, onRetry, onBuyNow, renderActions = auction => <DefaultActions auction={auction} /> }: AuctionResultsProps) {
    const now = useNow();
    const hours = state.request?.windowHours ?? 10;
    const working = state.status === "finding" || state.status === "checking";
    // Only auctions still running are shown; one that ends while the page is open drops off.
    const live = state.auctions.filter(auction => Date.parse(auction.endTime) > now);
    const view = auctionView(state, now);
    const limited = view === "stopped", none = view === "none";
    const [headline, subline] = working ? [`Finding auctions ending in the next ${hours} hours`, state.total ? `${state.total} found, soonest first.` : "Looking on eBay, soonest first."]
        : live.length ? [`${live.length} ${live.length === 1 ? "auction" : "auctions"} ending in the next ${hours} hours`, "Soonest first. Every copy passed our photo check."]
        : none ? ["Nothing ending soon", `${cardLabel}, next ${hours} hours.`]
        : ["Auctions ending soon", `${cardLabel}, next ${hours} hours.`];

    return <section className={styles.auctions} aria-labelledby="auctions-heading" aria-busy={working}>
        <header className={styles.head}>
            <div>
                <h2 id="auctions-heading" className={styles.headline} tabIndex={-1}>{headline}</h2>
                <p className={styles.subline} aria-live="polite">{subline}</p>
            </div>
            <div className={styles.windows} role="group" aria-label="Ending within">
                {([10, 12] as const).map(option => <button key={option} type="button" aria-pressed={hours === option} disabled={working && hours === option}
                    onClick={() => { if (hours !== option || !working) onWindowChange(option); }}>Next {option} hours</button>)}
            </div>
        </header>
        <div className={styles.layout}>
            <div className={styles.main}>
                {working && <div className={styles.progress} role="status">
                    <div className={styles.progressRow}>
                        <strong>{state.total ? `Checking photos of ${state.total} ${state.total === 1 ? "auction" : "auctions"}` : "Finding auctions on eBay"}</strong>
                        {state.total > 0 && <span>{state.checked} done</span>}
                    </div>
                    <div className={styles.bar}><span style={{ width: `${state.total ? Math.max(4, state.checked / state.total * 100) : 4}%` }} /></div>
                    <p>Same photo checks as Buy now: exact printing, English, creases and ink. Auctions show up as they pass.</p>
                </div>}
                {live.length > 0 && <ul className={styles.grid}>
                    {live.map(auction => <li key={auction.id}><AuctionTile auction={auction} now={now} actions={renderActions(auction)} /></li>)}
                </ul>}
                {working && <div className={styles.grid} aria-hidden="true">
                    {Array.from({ length: Math.max(1, Math.min(3, state.total - live.length || 3)) }, (_, index) => <div key={index} className={styles.skeleton} />)}
                </div>}
                {none && <div className={styles.empty}>
                    <svg width="40" height="40" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2.5M9 2h6" /></svg>
                    <h3>{state.total ? `No auction ending in the next ${hours} hours passed our photo check` : `No auctions for this card end in the next ${hours} hours`}</h3>
                    <p>{state.nextEndTime ? `The next one we found ends ${endsAt(state.nextEndTime, now)}. ` : ""}{hours === 10 ? "You can look a little further out, or buy one now." : "You can buy one now instead."}</p>
                    <div className={styles.buttons}>
                        {hours === 10 && <button type="button" className={styles.primary} onClick={() => onWindowChange(12)}>Look 12 hours out</button>}
                        <button type="button" className={styles.secondary} onClick={onBuyNow}>See Buy now copies</button>
                    </div>
                </div>}
                {(state.status === "error" || limited) && <div className={styles.error} role="alert">
                    <h3><svg width="22" height="22" viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" stroke="currentColor" strokeWidth="2.6" strokeLinecap="round" /></svg>
                        {state.error?.code === "NO_SEARCHES_LEFT" ? "No searches left right now" : state.error?.code === "EBAY_LIMIT" || state.stopped === "ebay-limit" ? "eBay is limiting listing checks right now" : "The auction check stopped before it finished"}</h3>
                    <p>{state.error?.message ?? (state.stopped === "ebay-limit" ? "Photos already checked are saved, so trying again later costs less."
                        : state.stopped === "spending-limit" ? "This search reached its checking limit. Try again in a little while." : "Something on our side stopped the checks. Try again in a moment.")}</p>
                    {state.error?.code !== "NO_SEARCHES_LEFT" && state.error?.code !== "INPUT" && <button type="button" className={styles.primary} onClick={onRetry}>Try again</button>}
                </div>}
            </div>
            <aside className={styles.side}>
                <MarketPanel state={state} />
                <div className={styles.how}><strong>How we predict the end price</strong>
                    <p>Recent sales of the same printing in the same condition (or grade), times the usual auction gap. The current bid is shown beside it but never changes the prediction.</p></div>
            </aside>
        </div>
    </section>;
}

function MarketPanel({ state }: { state: AuctionRunState }) {
    const market = state.market;
    if (market === undefined) return state.status === "idle" || state.status === "error" ? null : <div className={`${styles.market} ${styles.marketLoading}`} aria-hidden="true" />;
    if (!market?.price) return <div className={styles.market}>
        <div className={styles.eyebrow}>Recent eBay sales</div>
        <p>Too few recent sales of this printing to predict end prices. Auctions still show their current bid.</p>
    </div>;
    return <div className={styles.market}>
        <div className={styles.eyebrow}>Recent eBay sales, {market.label}</div>
        <div className={styles.marketPrice}>{wholeDollars(market.price)}</div>
        <p>From {market.salesUsed} {market.salesUsed === 1 ? "sale" : "sales"}{market.windowDays ? ` in the last ${market.windowDays} days` : ""}. Auctions for cards like this end about {GAP_PERCENT}% under that, before shipping.</p>
        {market.others.length > 0 && <dl className={styles.others}>
            {market.others.map(row => <div key={row.label}><dt>{row.label}</dt><dd>{wholeDollars(row.price)}</dd></div>)}
        </dl>}
    </div>;
}

function AuctionTile({ auction, now, actions }: { auction: AuctionCard; now: number; actions: ReactNode }) {
    const [imageFailed, setImageFailed] = useState(false);
    const soon = endingSoon(auction.endTime, now);
    return <article className={styles.card}>
        <div className={styles.picture}>
            {auction.image?.startsWith("https://") && !imageFailed
                ? <img src={auction.image} alt={auction.title} loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setImageFailed(true)} />
                : <span className={styles.placeholder} aria-hidden="true" />}
            <span className={soon ? `${styles.time} ${styles.soon}` : styles.time}>
                <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2.5" /></svg>
                {timeLeft(auction.endTime, now)}
            </span>
            <span className={styles.grade}>{auction.grade}</span>
        </div>
        <div className={styles.body}>
            <div>
                <div className={styles.eyebrow}>{auction.predicted === null ? "Next bid" : "Likely to end around"}</div>
                <div className={styles.priceRow}>
                    <span className={styles.price}>{auction.predicted === null ? money(auction.nextBid) : wholeDollars(auction.predicted)}</span>
                    <span>{auction.shipping === null ? "+ shipping not listed" : auction.shipping === 0 ? "Free shipping" : `+ ${money(auction.shipping)} shipping`}</span>
                </div>
                {auction.aboveUsual && <p className={styles.note}>The next bid is already above where this usually ends.</p>}
            </div>
            <dl className={styles.facts}>
                <div><dt>Bid now</dt><dd>{money(auction.currentBid)}</dd></div>
                <div><dt>Bids</dt><dd>{auction.bids}</dd></div>
                <div><dt>Shipping</dt><dd>{auction.shipping === null ? "Not listed" : auction.shipping === 0 ? "Free" : money(auction.shipping)}</dd></div>
            </dl>
            <p className={styles.meta}>Ends {endsAt(auction.endTime, now)}{auction.seller ? ` · ${auction.seller}${auction.sellerFeedback !== null ? ` (${auction.sellerFeedback}%)` : ""}` : ""}</p>
            <div className={styles.actions}>{actions}</div>
        </div>
    </article>;
}

/** Open on eBay, and a reminder before the auction ends (the sniper's reminder mode; never a bid). */
export function DefaultActions({ auction }: { auction: AuctionCard }) {
    const [reminder, setReminder] = useState<"idle" | "saving" | "saved" | "failed">("idle");
    async function remind() {
        setReminder("saving");
        try {
            const { quote } = await previewSnipe(auction.url, "reminder");
            await armSnipe(quote, "reminder", auction.predicted ?? auction.nextBid);
            setReminder("saved");
        } catch { setReminder("failed"); }
    }
    return <>
        <a className={styles.primary} href={auction.url} target="_blank" rel="noopener noreferrer">Open on eBay</a>
        <button type="button" className={styles.secondary} onClick={remind} disabled={reminder === "saving" || reminder === "saved"} aria-live="polite">
            {reminder === "saving" ? "Saving…" : reminder === "saved" ? "Reminder set" : reminder === "failed" ? "Try again" : "Remind me"}
        </button>
    </>;
}
