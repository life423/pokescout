import { useState, type FormEvent } from "react";
import { parseAuctionLink } from "../../../shared/listing-link.ts";
import { acquisitionCost, MONEY_CONFIG } from "../../../shared/money.ts";
import { dollars } from "../../../shared/format.ts";
import { activeAuction, type SniperJob, type SniperMode, type SniperQuote } from "../../../shared/sniper.ts";
import { DEFAULT_SNIPE_MARGIN, deliveredVsValue, SNIPE_MARGINS, suggestMaxBid } from "../../../shared/snipes/suggest.ts";
import type { SnipeGroupView } from "../../../shared/snipes/view.ts";
import { ApiRequestError, armSnipe, cancelSnipe, previewSnipe } from "../api";
import { StatusIcon } from "../components/StatusIcon";
import { useNow } from "../useNow";
import { addToGroup } from "./api";
import styles from "./Snipes.module.css";

export const SNIPE_LEADS = [6, 10, 30, 60] as const;
const ends = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
const percent = (value: number) => `${Math.round(Math.abs(value) * 100)}%`;
const message = (cause: unknown, fallback: string) => cause instanceof ApiRequestError && cause.code ? cause.message : fallback;

/**
 * Set up one snipe: confirm the auction with eBay, pick a maximum (suggested from the card's value when
 * we know it), pick the lead and optionally a group. Used inline on the Sniper page and from auction cards.
 */
export function SnipeSheet({ mode, initialUrl = "", value = null, groups = [], quiet = false, onSaved, onCancel }: {
    mode: SniperMode;
    initialUrl?: string;
    /** The card's value from Check value, when known. */
    value?: number | null;
    groups?: SnipeGroupView[];
    /** Another button on the page comes first, such as signing in to eBay. */
    quiet?: boolean;
    onSaved: (job: SniperJob, groupId: string | null) => void;
    onCancel?: () => void;
}) {
    const [url, setUrl] = useState(initialUrl);
    const [quote, setQuote] = useState<SniperQuote | null>(null);
    const [bid, setBid] = useState("");
    const [margin, setMargin] = useState<number>(DEFAULT_SNIPE_MARGIN);
    const [lead, setLead] = useState<number>(mode === "sandbox" ? SNIPE_LEADS[0] : 60);
    const [groupId, setGroupId] = useState("");
    const [working, setWorking] = useState<"preview" | "arm" | null>(null);
    const [error, setError] = useState("");
    const now = useNow(1000);
    const linkMode = parseAuctionLink(url)?.mode;
    const wrongKind = !!linkMode && linkMode !== mode;
    const maxBid = Number(bid);
    const validBid = /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(bid) && maxBid > 0;
    const shipping = quote?.shipping ?? null;
    const suggestion = quote && value && shipping !== null ? suggestMaxBid({ value, shipping, margin }) : null;
    const versus = validBid && value && shipping !== null ? deliveredVsValue({ maxBid, shipping, value }) : null;
    const needed = quote ? Math.max(quote.minimumBid ?? 0, quote.currentBid ?? 0) : 0;

    let blocked = "";
    if (quote) {
        if (!activeAuction({ buyingOption: "AUCTION", endTime: quote.endTime }, now)) blocked = "This auction has ended.";
        else if (mode === "sandbox" && quote.shipping === null) blocked = "Shipping must be confirmed before a test bid.";
        else if (mode === "sandbox" && quote.highBidder) blocked = "This buyer already has the highest bid.";
        else if (Date.parse(quote.endTime) - now <= lead * 1000 + 5_000) blocked = `Too close to the end for a ${lead}-second snipe.`;
        else if (!quote.minimumBid) blocked = "eBay hasn’t confirmed the next minimum bid. Check the auction again.";
        else if (validBid && maxBid < needed) blocked = `Your maximum must be at least ${dollars(needed)}.`;
    }
    const ready = !!quote && validBid && !blocked && !working;

    async function preview(event: FormEvent) {
        event.preventDefault();
        if (working || !url.trim() || wrongKind) return;
        setWorking("preview"); setQuote(null); setBid(""); setError("");
        try { setQuote((await previewSnipe(url.trim(), mode)).quote); }
        catch (cause) { setError(message(cause, "We couldn’t confirm the auction with eBay. Check the link and try again.")); }
        finally { setWorking(null); }
    }
    async function arm(event: FormEvent) {
        event.preventDefault();
        if (!ready || !quote) return;
        setWorking("arm"); setError("");
        try {
            const { job } = await armSnipe(quote, mode, maxBid, lead);
            if (groupId) {
                try { await addToGroup(groupId, job.id); }
                catch (cause) {
                    // A snipe meant for a group must not bid on its own: take it back off the schedule.
                    const undone = await cancelSnipe(job.id).then(() => true, () => false);
                    setError(undone ? message(cause, "That snipe couldn’t join the group, so it wasn’t scheduled.")
                        : "That snipe couldn’t join the group and is still scheduled on its own. Cancel it in your snipes.");
                    onSaved(undone ? { ...job, status: "CANCELLED" } : job, null);
                    return;
                }
            }
            onSaved(job, groupId || null);
            setQuote(null); setBid(""); setUrl(""); setGroupId("");
        } catch (cause) { setError(message(cause, "We couldn’t confirm the schedule. Check your snipes before trying again.")); }
        finally { setWorking(null); }
    }

    return <div className={styles.sheet}>
        <form className={styles.lookup} onSubmit={preview}>
            <label className={styles.field}>{mode === "sandbox" ? "eBay Sandbox auction link" : "eBay auction link or item number"}
                <input value={url} disabled={!!working} placeholder={mode === "sandbox" ? "https://www.sandbox.ebay.com/itm/…" : "Paste an eBay auction link"}
                    onChange={event => { setUrl(event.target.value); setQuote(null); setError(""); }} />
            </label>
            <button className={quote || quiet ? styles.button : styles.primary} type="submit" disabled={!!working || !url.trim() || wrongKind}>{working === "preview" ? "Checking…" : "Check auction"}</button>
        </form>
        {wrongKind && <p className={styles.note}>{mode === "sandbox" ? "That’s a live eBay link. Test snipes need an eBay Sandbox auction." : "That’s an eBay Sandbox link. Switch to Test snipe to use it."}</p>}
        {quote && <form className={styles.terms} onSubmit={arm}>
            <a className={styles.title} href={quote.url} target="_blank" rel="noreferrer">{quote.title} ↗</a>
            <dl className={styles.facts}>
                <div><dt>Current bid</dt><dd>{dollars(quote.currentBid)}</dd></div>
                <div><dt>Shipping</dt><dd>{shipping === null ? "Unquoted" : shipping === 0 ? "Free" : dollars(shipping)}</dd></div>
                <div><dt>Ends</dt><dd><time dateTime={quote.endTime}>{ends.format(new Date(quote.endTime))}</time></dd></div>
                {value ? <div><dt>Value</dt><dd>{dollars(value)}</dd></div> : null}
            </dl>
            {value && shipping !== null && <div className={styles.suggest}>
                <div className={styles.suggestHead}><span>Suggested max</span>
                    <div className={styles.segment} role="group" aria-label="Margin under value">
                        {SNIPE_MARGINS.map(choice => <button key={choice} type="button" aria-pressed={margin === choice} onClick={() => setMargin(choice)}>{percent(choice)} under</button>)}
                    </div>
                </div>
                {suggestion ? <button type="button" className={styles.useSuggestion} onClick={() => setBid(suggestion.toFixed(2))}>
                    Use <strong>{dollars(suggestion)}</strong><span>delivered {dollars(acquisitionCost(suggestion, shipping, MONEY_CONFIG.buying))} with tax</span>
                </button> : <p className={styles.note}>Shipping alone eats the margin on this one.</p>}
            </div>}
            <label className={styles.field}>Your maximum item bid
                <input type="number" min="0.01" step="0.01" inputMode="decimal" placeholder="0.00" value={bid} disabled={!!working} onChange={event => setBid(event.target.value)} />
            </label>
            {validBid && shipping !== null && <p className={styles.note}>
                At your max you’d pay <strong>{dollars(acquisitionCost(maxBid, shipping, MONEY_CONFIG.buying))}</strong> delivered with tax
                {versus !== null && <span className={versus <= 0 ? styles.under : styles.over}>, {percent(versus)} {versus <= 0 ? "under" : "over"} value</span>}.
            </p>}
            <div className={styles.two}>
                {mode === "sandbox" && <label className={styles.field}>Bid with
                    <select value={lead} disabled={!!working} onChange={event => setLead(Number(event.target.value))}>
                        {SNIPE_LEADS.map(seconds => <option key={seconds} value={seconds}>{seconds} seconds left</option>)}
                    </select>
                </label>}
                {groups.length > 0 && <label className={styles.field}>Group
                    <select value={groupId} disabled={!!working} onChange={event => setGroupId(event.target.value)}>
                        <option value="">No group</option>
                        {groups.map(group => <option key={group.id} value={group.id}>{group.name} (win {group.winLimit})</option>)}
                    </select>
                </label>}
            </div>
            {blocked && <p className={styles.caution}><StatusIcon tone="warning" />{blocked}</p>}
            <div className={styles.actions}>
                <button className={quiet ? styles.button : styles.primary} type="submit" disabled={!ready}>{working === "arm" ? "Scheduling…" : mode === "sandbox" ? "Schedule test snipe" : "Set reminder"}</button>
                {onCancel && <button className={styles.ghost} type="button" onClick={onCancel}>Cancel</button>}
            </div>
            <p className={styles.note}>{mode === "sandbox"
                ? "The server rechecks the auction right before it bids. You can cancel up to the last minute."
                : "You’ll get a reminder a minute before the end. You place the bid on eBay."}</p>
        </form>}
        {error && <p role="alert" className={styles.failure}><StatusIcon tone="error" />{error}</p>}
    </div>;
}
