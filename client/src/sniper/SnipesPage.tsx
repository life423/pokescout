import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { createPortal } from "react-dom";
import { dollars } from "../../../shared/format.ts";
import type { SniperJob, SniperMode } from "../../../shared/sniper.ts";
import { groupProgress, snipeChip, sortSnipes, timeLeft, type SnipeOutcome } from "../../../shared/snipes/view.ts";
import { ApiRequestError, cancelSnipe, fetchAuctionJobs } from "../api";
import { EbayBuyerAccount } from "../components/account/EbayBuyerAccount";
import { StatusIcon } from "../components/common/StatusIcon";
import { useNow } from "../useNow";
import { addToGroup, createGroup, deleteGroup, fetchSnipes, removeFromGroup, type SnipesState } from "./api";
import { SnipeSheet } from "./SnipeSheet";
import styles from "./Snipes.module.css";

const ended = new Intl.DateTimeFormat(undefined, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" });
const failure = (cause: unknown, fallback: string) => cause instanceof ApiRequestError && cause.code ? cause.message : fallback;
const EMPTY: SnipesState = { jobs: [], groups: [], outcomes: [] };

function Chip({ job, outcome, groupDone, now }: { job: SniperJob; outcome?: SnipeOutcome; groupDone: boolean; now: number }) {
    const chip = snipeChip(job, outcome, now, groupDone);
    const icon = chip.tone === "lost" ? "error" : chip.tone === "warn" ? "warning" : null;
    return <span className={styles.chip} data-tone={chip.tone} title={chip.detail}>
        {icon && <StatusIcon tone={icon} size={13} />}{chip.label}
    </span>;
}

/** The Sniper page: every snipe with its status, groups that win N of many, and quick add. */
export function SnipesPage({ allowSandbox, returnNotice }: { allowSandbox: boolean; returnNotice?: string }) {
    const [mode, setMode] = useState<SniperMode>(allowSandbox ? "sandbox" : "reminder");
    const [state, setState] = useState<SnipesState | null>(null);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState("");
    const [busy, setBusy] = useState("");
    // Unknown until eBay's connection has been checked, so no button lights up and then goes dark.
    const [signInNeeded, setSignInNeeded] = useState<boolean | null>(null);
    const [dismissed, setDismissed] = useState<string[]>([]);
    const [newGroup, setNewGroup] = useState({ name: "", winLimit: "1" });
    const inFlight = useRef<AbortController | null>(null);
    const now = useNow(1000);
    // eBay returns to localhost, where the browser must already hold its consent cookie.
    const needsLocalhost = ["127.0.0.1", "[::1]"].includes(window.location.hostname);
    useEffect(() => {
        if (!needsLocalhost) return;
        const home = new URL("/?view=sniper", window.location.origin);
        home.hostname = "localhost";
        window.location.replace(home.href);
    }, [needsLocalhost]);

    const refresh = useCallback(async () => {
        if (inFlight.current) return;
        const controller = new AbortController(); inFlight.current = controller;
        try {
            const next = allowSandbox ? await fetchSnipes(controller.signal) : { ...EMPTY, jobs: (await fetchAuctionJobs(controller.signal, false)).jobs };
            if (!controller.signal.aborted) { setState(next); setError(""); }
        } catch { if (!controller.signal.aborted) setError("We couldn’t load your snipes. Try again."); }
        finally { if (inFlight.current === controller) inFlight.current = null; }
    }, [allowSandbox]);

    const jobs = useMemo(() => sortSnipes(state?.jobs ?? [], now), [state, now]);
    const outcomes = useMemo(() => new Map((state?.outcomes ?? []).map(entry => [entry.jobId, entry.outcome])), [state]);
    const finalPrice = useMemo(() => new Map((state?.outcomes ?? []).map(entry => [entry.jobId, entry.finalPrice])), [state]);
    const groups = state?.groups ?? [];
    const groupOf = (id: string) => groups.find(group => group.jobIds.includes(id));
    const progress = new Map(groups.map(group => [group.id, groupProgress(group, jobs, outcomes)]));
    const live = jobs.filter(job => job.status === "ARMED" || job.status === "SUBMITTING");
    // Poll faster while something is about to fire or a result is pending.
    const soonest = live.reduce((time, job) => Math.min(time, Date.parse(job.quote.endTime) - job.leadSeconds * 1000 - now), Infinity);
    const pending = jobs.some(job => !outcomes.has(job.id) && job.status !== "CANCELLED" && Date.parse(job.quote.endTime) <= now && now - Date.parse(job.quote.endTime) < 30 * 60_000);
    const interval = soonest < 90_000 || pending ? 3_000 : live.length ? 30_000 : 0;

    useEffect(() => {
        void refresh();
        window.addEventListener("focus", refresh);
        return () => { window.removeEventListener("focus", refresh); inFlight.current?.abort(); };
    }, [refresh]);
    useEffect(() => {
        if (!interval) return;
        const timer = window.setInterval(refresh, interval);
        return () => window.clearInterval(timer);
    }, [refresh, interval]);

    async function act(key: string, work: () => Promise<unknown>, done: string, fallback: string) {
        setBusy(key); setNotice(""); setError("");
        try { await work(); setNotice(done); inFlight.current?.abort(); inFlight.current = null; await refresh(); return true; }
        catch (cause) { setError(failure(cause, fallback)); return false; }
        finally { setBusy(""); }
    }
    function chooseMode(next: SniperMode) {
        if (next !== mode) { setMode(next); setSignInNeeded(null); }
    }
    function saved(job: SniperJob) {
        setNotice(job.status === "CANCELLED" ? "" : `Scheduled · ${job.quote.title}`);
        inFlight.current?.abort(); inFlight.current = null;
        void refresh();
    }
    function addGroup(event: FormEvent) {
        event.preventDefault();
        const winLimit = Number(newGroup.winLimit);
        void act("group", () => createGroup(newGroup.name, winLimit), `Group “${newGroup.name.trim()}” added.`, "We couldn’t add that group.")
            .then(ok => { if (ok) setNewGroup({ name: "", winLimit: "1" }); });
    }

    const reminders = jobs.filter(job => job.status === "REMINDER" && !dismissed.includes(job.id) && Date.parse(job.quote.endTime) > now);
    const waking = live.some(job => job.mode === "sandbox");

    if (needsLocalhost) return null;
    return <>
        {reminders.length > 0 && createPortal(<aside className={styles.alert} aria-label="Ending auctions">
            <div role="alert">{reminders.map(job => <p key={job.id}><strong>Ending soon · {job.quote.title}</strong><br />
                Your maximum is {dollars(job.maxBid)}. <a href={job.quote.url} target="_blank" rel="noreferrer">Bid on eBay ↗</a></p>)}</div>
            <button type="button" aria-label="Dismiss auction reminders" onClick={() => setDismissed(previous => [...previous, ...reminders.map(job => job.id)])}>×</button>
        </aside>, document.body)}
        <div className={styles.page}>
            <section className={styles.panel} aria-labelledby="snipes-heading">
                <header className={styles.panelHead}>
                    <h2 id="snipes-heading">Snipes</h2>
                    <span className={styles.sub}>{live.length ? `${live.length} scheduled` : "Nothing scheduled"}</span>
                    {allowSandbox && <span className={styles.pill}>eBay Sandbox</span>}
                </header>
                {notice && <p role="status" className={styles.notice}>{notice}</p>}
                {error && <div className={styles.errorRow}><p role="alert" className={styles.failure}><StatusIcon tone="error" />{error}</p>
                    <button type="button" className={styles.button} onClick={() => void refresh()}>Try again</button></div>}
                {!state && !error && <p role="status" className={styles.empty}>Loading snipes…</p>}
                {state && jobs.length === 0 && <div className={styles.empty}>
                    <p><strong>No snipes yet.</strong></p>
                    <p>{allowSandbox
                        ? "Paste an auction link into the box on this page. A test snipe bids from your eBay Sandbox account in the last seconds, up to your maximum. No real money moves. For a real eBay auction, choose Reminder: Pokescout reminds you a minute before it ends and you place the bid yourself on eBay."
                        : "Paste an eBay auction link into the box on this page. Pokescout reminds you a minute before it ends, and you place the bid yourself on eBay."}</p>
                </div>}
                {jobs.length > 0 && <ul className={styles.list}>{jobs.map(job => {
                    const group = groupOf(job.id);
                    const groupDone = !!group && job.status === "CANCELLED" && !!progress.get(group.id)?.done;
                    const isLive = job.status === "ARMED" || job.status === "SUBMITTING";
                    const left = Date.parse(job.quote.endTime) - now;
                    const paid = finalPrice.get(job.id);
                    return <li key={job.id} className={styles.row} data-live={isLive || undefined}>
                        <div className={styles.item}>
                            <a href={job.quote.url} target="_blank" rel="noreferrer" className={styles.itemTitle}>{job.quote.title}</a>
                            <span className={styles.itemSub}>{job.mode === "sandbox" ? `Test snipe · ${job.leadSeconds}s` : "Reminder"}{group && <> · <b className={styles.groupTag}>{group.name}</b></>}</span>
                        </div>
                        <Chip job={job} outcome={outcomes.get(job.id)} groupDone={groupDone} now={now} />
                        <div className={styles.money}><strong>{dollars(job.maxBid)}</strong><span>{outcomes.get(job.id) === "WON" && paid != null ? `won at ${dollars(paid)}` : "max"}</span></div>
                        <div className={styles.when}>{isLive
                            ? <strong className={left < 10 * 60_000 ? styles.soon : undefined}>{timeLeft(job.quote.endTime, now)}</strong>
                            : <span>{ended.format(new Date(job.quote.endTime))}</span>}</div>
                        <div className={styles.rowActions}>
                            {job.status === "ARMED" && groups.length > 0 && <select aria-label={`Group for ${job.quote.title}`} value={group?.id ?? ""} disabled={!!busy}
                                onChange={event => {
                                    const target = event.target.value;
                                    void act(job.id, () => target ? addToGroup(target, job.id) : removeFromGroup(group!.id, job.id), target ? "Moved to group." : "Removed from group.", "We couldn’t change the group.");
                                }}>
                                <option value="">No group</option>
                                {groups.map(entry => <option key={entry.id} value={entry.id}>{entry.name}</option>)}
                            </select>}
                            {job.status === "ARMED" && <button type="button" className={styles.button} disabled={!!busy}
                                onClick={() => void act(job.id, () => cancelSnipe(job.id), `Cancelled · ${job.quote.title}`, "We couldn’t confirm the cancellation. Refresh to check.")}>
                                {busy === job.id ? "Cancelling…" : "Cancel"}</button>}
                        </div>
                        {snipeChip(job, outcomes.get(job.id), now, groupDone).detail && <p className={styles.detail}>{snipeChip(job, outcomes.get(job.id), now, groupDone).detail}</p>}
                    </li>;
                })}</ul>}
            </section>
            <aside className={styles.rail}>
                <section className={styles.panel} aria-labelledby="quick-add">
                    <header className={styles.panelHead}><h3 id="quick-add">Quick add</h3>
                        {allowSandbox && <div className={styles.segment} role="group" aria-label="Snipe type">
                            <button type="button" aria-pressed={mode === "sandbox"} onClick={() => chooseMode("sandbox")}>Test snipe</button>
                            <button type="button" aria-pressed={mode === "reminder"} onClick={() => chooseMode("reminder")}>Reminder</button>
                        </div>}
                    </header>
                    <SnipeSheet key={mode} mode={mode} quiet={mode === "sandbox" && signInNeeded !== false} groups={groups} onSaved={saved} />
                </section>
                {allowSandbox && <section className={styles.panel} aria-labelledby="groups-heading">
                    <header className={styles.panelHead}><h3 id="groups-heading">Groups</h3><span className={styles.sub}>Win some, skip the rest</span></header>
                    {groups.map(group => {
                        const stats = progress.get(group.id)!;
                        return <div key={group.id} className={styles.group}>
                            <div className={styles.groupHead}><b>{group.name}</b><span>{stats.done ? "Done" : `${stats.won} of ${group.winLimit} won`}</span></div>
                            <div className={styles.bar} role="progressbar" aria-label={`${group.name} wins`} aria-valuemin={0} aria-valuemax={group.winLimit} aria-valuenow={stats.won}>
                                <i style={{ width: `${Math.min(100, (stats.won / group.winLimit) * 100)}%` }} /></div>
                            <div className={styles.groupFoot}><span>{stats.waiting} waiting · {stats.total} in group</span>
                                <button type="button" className={styles.ghost} disabled={!!busy} onClick={() => void act(group.id, () => deleteGroup(group.id), "Group removed. Its snipes stay scheduled.", "We couldn’t remove that group.")}>Remove</button></div>
                        </div>;
                    })}
                    <form className={styles.groupForm} onSubmit={addGroup}>
                        <label className={styles.field}>New group<input value={newGroup.name} maxLength={60} placeholder="e.g. Base Set Charizard" onChange={event => setNewGroup(previous => ({ ...previous, name: event.target.value }))} /></label>
                        <label className={styles.field}>Win<input type="number" min={1} max={50} value={newGroup.winLimit} onChange={event => setNewGroup(previous => ({ ...previous, winLimit: event.target.value }))} /></label>
                        <button type="submit" className={styles.button} disabled={!!busy || !newGroup.name.trim()}>Add</button>
                    </form>
                    <p className={styles.note}>Once a group wins its number, Pokescout cancels the rest. Each snipe in a group fires at least a minute after the one before it ends.</p>
                </section>}
                <EbayBuyerAccount key={mode} environment={mode === "sandbox" ? "sandbox" : "production"} returnNotice={returnNotice}
                    signInFirst={mode === "sandbox"} onSignInNeeded={setSignInNeeded} />
                {waking && <p className={styles.awake}>Pokescout stays awake until your last snipe fires.</p>}
            </aside>
        </div>
    </>;
}
