import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { parseAuctionLink } from "../../../shared/listing-link.ts";
import { StatusIcon } from "./StatusIcon";
import { DEFAULT_SNIPER_LEAD_SECONDS } from "../../../shared/sniper.ts";
import type { SniperJob, SniperMode, SniperQuote } from "../../../shared/sniper.ts";
import { REMINDER_WINDOW_HOURS, withinReminderWindow } from "../../../shared/sniper.ts";
import { MONEY_CONFIG } from "../../../shared/money.ts";
import { acquisitionCost } from "../../../shared/money.ts";
import { ApiRequestError, armSnipe, cancelSnipe, fetchAuctionJobs, previewSnipe } from "../api";
import { dollars } from "../../../shared/format.ts";
import { useNow } from "../useNow";
import { EbayBuyerAccount } from "./EbayBuyerAccount";
import styles from "./AuctionSniper.module.css";

const endDate = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", second: "2-digit", timeZoneName: "short" });
const statusLabel: Record<SniperJob["status"], string> = {
    ARMED: "Scheduled", REMINDER: "Reminder issued", SUBMITTING: "In progress",
    SUBMITTED: "Completed", SKIPPED: "Skipped", CANCELLED: "Cancelled", UNCERTAIN: "Check auction",
};

function Countdown({ endTime }: { endTime: string }) {
    const now = useNow(1000);
    const seconds = Math.max(0, Math.ceil((Date.parse(endTime) - now) / 1000));
    if (!seconds) return <>Ended</>;
    const hours = Math.floor(seconds / 3600);
    const minutes = Math.floor(seconds / 60) % 60;
    return <>{hours > 0 ? `${hours}h ` : ""}{minutes > 0 || hours > 0 ? `${minutes}m ` : ""}{seconds % 60}s left</>;
}

function reminderError(cause: unknown, fallback: string) {
    return cause instanceof ApiRequestError && cause.code === "AUCTION_INPUT" ? cause.message : fallback;
}

function PlanForm({ mode, url, setUrl, allowSandbox, switchMode, onSaved }: {
    mode: SniperMode; url: string; setUrl: (url: string) => void; allowSandbox: boolean;
    switchMode: (mode: SniperMode) => void; onSaved: (job: SniperJob) => void;
}) {
    const linkMode = parseAuctionLink(url)?.mode;
    const otherMode = linkMode && linkMode !== mode ? linkMode : null;
    const [quote, setQuote] = useState<SniperQuote | null>(null);
    const [bid, setBid] = useState("");
    const [working, setWorking] = useState<"preview" | "arm" | null>(null);
    const [error, setError] = useState("");
    const now = useNow(1000);
    const maxBid = Number(bid);
    const validBid = /^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(bid) && maxBid > 0 && Number.isFinite(maxBid);
    const withinWindow = quote && withinReminderWindow({ buyingOption: "AUCTION", endTime: quote.endTime }, now);
    const [leadSeconds, setLeadSeconds] = useState<number>(DEFAULT_SNIPER_LEAD_SECONDS[mode]);
    const tooLate = quote && Date.parse(quote.endTime) - now <= leadSeconds * 1000;
    let blocked: string | null = null;
    if (quote) {
        if (!withinWindow) blocked = `Choose an active auction ending within ${REMINDER_WINDOW_HOURS} hours.`;
        else if (mode === "sandbox" && quote.shipping === null) blocked = "Shipping must be confirmed before scheduling a test bid.";
        else if (mode === "sandbox" && quote.highBidder) blocked = "This buyer already has the highest bid.";
        else if (tooLate) blocked = `The ${leadSeconds}-second scheduling deadline has passed.`;
        else if (quote.minimumBid == null || quote.minimumBid <= 0) blocked = "eBay hasn’t confirmed the next minimum bid. Check the auction again.";
        else if (validBid && maxBid < Math.max(quote.minimumBid, quote.currentBid ?? 0)) blocked = "The bid needed exceeds your limit.";
    }
    const canArm = quote && validBid && !blocked && !working;
    function resetPreview() { setQuote(null); setBid(""); setError(""); }

    const preview = useCallback(async (value: string, signal?: AbortSignal) => {
        if (signal?.aborted) return;
        setWorking("preview"); setQuote(null); setBid(""); setError("");
        try {
            const { quote: fresh } = await previewSnipe(value, mode, undefined, signal);
            if (signal?.aborted) return;
            setQuote(fresh);
        } catch (cause) { if (!signal?.aborted) setError(reminderError(cause, "We couldn’t confirm the auction details with eBay. Check the listing and try again.")); }
        finally { if (!signal?.aborted) setWorking(null); }
    }, [mode]);
    function check(event: FormEvent) {
        event.preventDefault();
        if (working || !url.trim()) return;
        if (otherMode) {
            if (otherMode === "reminder" || allowSandbox) switchMode(otherMode);
            return;
        }
        void preview(url.trim());
    }
    async function arm(event: FormEvent) {
        event.preventDefault();
        if (!canArm || !quote) return;
        setWorking("arm"); setError("");
        try {
            const { job } = await armSnipe(quote, mode, maxBid, undefined, leadSeconds);
            onSaved(job); setQuote(null); setBid(""); setUrl("");
        } catch (cause) { setError(reminderError(cause, "We couldn’t confirm the schedule. Check Your auctions before trying again.")); }
        finally { setWorking(null); }
    }
    return <section className={styles.planner} aria-labelledby="auction-setup">
        <h3 id="auction-setup">{mode === "sandbox" ? "Set up a test snipe" : "Set up a live auction reminder"}</h3>
        <p>{mode === "sandbox" ? "Paste a Sandbox auction link, then preview it to choose your maximum bid and timing."
            : "Paste a live auction link to set a reminder. You place the bid yourself on eBay."}</p>
        <form className={styles.lookup} onSubmit={check}>
            <label>{mode === "sandbox" ? "eBay Sandbox auction link" : "eBay auction link or item number"}
                <input type="text" value={url} placeholder={mode === "sandbox" ? "https://www.sandbox.ebay.com/itm/…" : "Paste an eBay auction link"} disabled={!!working}
                    onChange={event => { setUrl(event.target.value); resetPreview(); }} required />
            </label>
            <button className={quote ? styles.secondary : styles.primary} type="submit" disabled={!!working || !url.trim() || (otherMode === "sandbox" && !allowSandbox)}>{working === "preview" ? "Checking…" : otherMode === "reminder" ? "Use live auction reminder" : otherMode === "sandbox" && allowSandbox ? "Use Sandbox test bid" : "Preview auction"}</button>
        </form>
        {otherMode && <p role="status" className={styles.caution}>{otherMode === "reminder"
            ? "This is a live eBay listing. Pokescout can remind you before it ends."
            : allowSandbox ? "This link opens an eBay Sandbox test listing." : "Sandbox test bids require an administrator account."}</p>}
        {error && <p role="alert" className={styles.failure}><StatusIcon tone="error" />{error}</p>}
        {quote && <form className={styles.terms} onSubmit={arm}>
            <h4><a href={quote.url} target="_blank" rel="noreferrer">{quote.title} ↗</a></h4>
            <dl className={styles.facts}>
                <div><dt>Current bid</dt><dd>{dollars(quote.currentBid)}</dd></div>
                <div><dt>Next minimum bid</dt><dd>{quote.minimumBid == null ? "Check on eBay" : dollars(quote.minimumBid)}</dd></div>
                <div><dt>Shipping</dt><dd>{quote.shipping == null ? "Unquoted" : quote.shipping === 0 ? "Free" : dollars(quote.shipping)}</dd></div>
                <div><dt>Auction ends</dt><dd><time dateTime={quote.endTime}>{endDate.format(new Date(quote.endTime))}</time></dd></div>
            </dl>
            <label className={styles.bid}>Your maximum item bid (USD)
                <input type="number" min="0.01" step="0.01" required inputMode="decimal" value={bid} disabled={!!working}
                    onChange={event => setBid(event.target.value)} placeholder="0.00" />
            </label>
            {validBid && quote.shipping != null && <p>At your maximum, estimated total with shipping and tax is <strong>{dollars(acquisitionCost(maxBid, quote.shipping, MONEY_CONFIG.buying))}</strong>.</p>}
            {mode === "sandbox" && <label className={styles.bid}>Submit test bid before close
                <select value={leadSeconds} disabled={!!working} onChange={event => setLeadSeconds(Number(event.target.value))}>
                    {[5, 10, 30, 60].map(seconds => <option key={seconds} value={seconds}>{seconds} seconds</option>)}
                </select>
            </label>}
            {mode === "sandbox" && canArm && <p role="status">Pokescout will attempt a test bid of up to <strong>{dollars(maxBid)}</strong> with {leadSeconds} seconds left.</p>}
            {blocked && <p className={styles.caution}><StatusIcon tone="warning" />{blocked}</p>}
            <div className={styles.confirm}>
                <button className={styles.primary} type="submit" disabled={!canArm}>{working === "arm" ? "Scheduling…" : mode === "sandbox" ? "Schedule test bid" : "Set reminder"}</button>
                <p>{mode === "sandbox" ? "Keep the local server running. It rechecks the auction before submitting your maximum bid." : "Keep the app open for your one-minute reminder. You place the bid on eBay."}</p>
            </div>
        </form>}
    </section>;
}

export function AuctionSniper({ returnNotice, allowSandbox }: { returnNotice?: string; allowSandbox: boolean }) {
    const [mode, setMode] = useState<SniperMode>(() => allowSandbox && new URLSearchParams(location.search).get("auctionMode") === "sandbox" ? "sandbox" : "reminder");
    const [url, setUrl] = useState("");
    const [jobs, setJobs] = useState<SniperJob[] | null>(null);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [cancelling, setCancelling] = useState("");
    const [dismissed, setDismissed] = useState<string[]>([]);
    const request = useRef<AbortController | null>(null);
    const needsLocalhost = typeof window !== "undefined" && ["127.0.0.1", "[::1]"].includes(window.location.hostname);
    useEffect(() => {
        if (needsLocalhost) {
            // eBay returns to localhost, where the browser must still have its consent cookie.
            const home = new URL("/?view=sniper", window.location.origin);
            home.hostname = "localhost";
            window.location.replace(home.href);
        }
    }, [needsLocalhost]);
    const refresh = useCallback(async () => {
        if (request.current && !request.current.signal.aborted) return;
        const controller = new AbortController(); request.current = controller;
        try {
            const result = await fetchAuctionJobs(controller.signal, allowSandbox);
            if (!controller.signal.aborted) { setJobs(result.jobs); setError(""); }
        } catch { if (!controller.signal.aborted) setError("We couldn’t load your auction reminders. Try again."); }
        finally { if (request.current === controller) request.current = null; }
    }, [allowSandbox]);
    const now = Date.now();
    const nextCheck = (jobs ?? []).reduce((delay, job) => {
        const end = Date.parse(job.quote.endTime);
        if (job.status === "REMINDER" && end > now) return Math.min(delay, end - now + 100);
        if (job.status === "SUBMITTING") return Math.min(delay, 1500);
        if (job.status !== "ARMED") return delay;
        const untilDue = end - job.leadSeconds * 1000 - now;
        return Math.min(delay, Math.max(1500, Math.min(60_000, untilDue + 250)));
    }, Infinity);
    useEffect(() => {
        void refresh();
        window.addEventListener("focus", refresh);
        return () => { window.removeEventListener("focus", refresh); request.current?.abort(); };
    }, [refresh]);
    useEffect(() => {
        if (!Number.isFinite(nextCheck)) return;
        const timer = window.setInterval(refresh, nextCheck);
        return () => window.clearInterval(timer);
    }, [refresh, nextCheck]);

    function update(job: SniperJob) {
        request.current?.abort();
        setJobs(previous => [job, ...(previous ?? []).filter(other => other.id !== job.id)]);
        setError(""); setNotice(`${statusLabel[job.status]} · ${job.quote.title}`);
    }
    async function cancel(id: string) {
        setCancelling(id); setNotice("");
        try { update((await cancelSnipe(id)).job); return true; }
        catch (cause) { setError(reminderError(cause, "We couldn’t confirm the cancellation. Refresh your auctions to check.")); return false; }
        finally { setCancelling(""); }
    }
    const reminders = jobs?.filter(job => job.status === "REMINDER" && !dismissed.includes(job.id) && Date.parse(job.quote.endTime) > now) ?? [];
    return <>
        {reminders.length > 0 && createPortal(<aside className={styles.alert} aria-label="Ending auctions">
            <div role="alert">{reminders.map(job => <p key={job.id}><strong>Ending soon · {job.quote.title}</strong><br />
                Your maximum is {dollars(job.maxBid)}. <a href={job.quote.url} target="_blank" rel="noreferrer">Bid on eBay ↗</a></p>)}</div>
            <button type="button" aria-label="Dismiss auction reminders" onClick={() => setDismissed(previous => [...previous, ...reminders.map(job => job.id)])}>×</button>
        </aside>, document.body)}
        {!needsLocalhost && <section className={styles.workspace} aria-labelledby="auction-sniper-heading">
            <header><h2 id="auction-sniper-heading">Auction sniper</h2>
                <p>Eligible auctions end within {REMINDER_WINDOW_HOURS} hours.{allowSandbox && " Automatic bidding is available in eBay Sandbox."}</p></header>
            {allowSandbox && <div className={styles.confirm} role="group" aria-label="Auction mode">
                <button type="button" className={styles.secondary} aria-pressed={mode === "reminder"} onClick={() => setMode("reminder")}>Live auction reminder</button>
                <button type="button" className={styles.secondary} aria-pressed={mode === "sandbox"} onClick={() => setMode("sandbox")}>Automatic test snipe</button>
            </div>}
            <PlanForm key={mode + "-form"} mode={mode} url={url} setUrl={setUrl} allowSandbox={allowSandbox} switchMode={setMode} onSaved={update} />
            <EbayBuyerAccount key={mode} environment={mode === "sandbox" ? "sandbox" : "production"} returnNotice={returnNotice} />
            <section className={styles.roster} aria-labelledby="sniper-jobs"><h3 id="sniper-jobs">Your auctions</h3>
                {notice && <p role="status">{notice}</p>}
                {error && <div className={styles.error}><p role="alert" className={styles.failure}><StatusIcon tone="error" />{error}</p><button type="button" className={styles.secondary} onClick={() => void refresh()}>Refresh auctions</button></div>}
                {!jobs && !error && <p role="status">Loading auctions…</p>}
                {jobs?.length === 0 && <p>No auctions scheduled.</p>}
                {!!jobs?.length && <ul>{[...jobs].sort((a, b) => {
                    const aActive = a.status === "ARMED", bActive = b.status === "ARMED";
                    return aActive && bActive ? Date.parse(a.quote.endTime) - Date.parse(b.quote.endTime) : Number(bActive) - Number(aActive) || Date.parse(b.updatedAt) - Date.parse(a.updatedAt);
                }).map(job => <li key={job.id}>
                    <div className={styles.jobHead}><span className={styles.state} data-status={job.status}>{statusLabel[job.status]}</span>
                        <span>{job.mode === "sandbox" ? "Sandbox test bid" : "eBay reminder"}</span></div>
                    <h4><a href={job.quote.url} target="_blank" rel="noreferrer">{job.quote.title} ↗</a></h4>
                    <div className={styles.jobFacts}><strong>Max bid {dollars(job.maxBid)}</strong><span>{job.status === "ARMED" ? <Countdown endTime={job.quote.endTime} /> : endDate.format(new Date(job.quote.endTime))}</span></div>
                    {["SKIPPED", "UNCERTAIN", "SUBMITTED"].includes(job.status) && <p>{job.message}</p>}
                    {job.status === "ARMED" && <button className={styles.secondary} type="button" disabled={!!cancelling} onClick={() => void cancel(job.id)}>{cancelling === job.id ? "Cancelling…" : job.mode === "sandbox" ? "Cancel test bid" : "Cancel reminder"}</button>}
                </li>)}</ul>}
            </section>
        </section>}
    </>;
}
