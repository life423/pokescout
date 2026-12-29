import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent } from "react";
import { request } from "../../api";
import { FLIP_SHOWN } from "../flips/shown.ts";
import styles from "./AdminPanel.module.css";

interface Member {
    id: string; email: string; name: string | null; lastSignInAt: string; freeUsed: boolean; paid: number;
    recentCount: number; unlimited: boolean; environmentUnlimited: boolean; self: boolean; status: "active" | "blocked";
}
interface Summary {
    sharedDailyBudget: { committedUsd: number; limitUsd: number; spentUsd?: number | null; setAsideUsd?: number | null };
    totalAccounts: number; newAccounts: number; freeSearches: number; paidSearches: number; unlimitedSearches: number;
    searchStartDay: string; settledUsd: Record<string, number>;
}
interface Entry { operationId: string; targetAccountId: string; action: string; details: number | boolean; at: number }
interface Search { searchId: string; kind: string; day: string; criteria: string; providerUsd: number }
const money = (amount: number) => amount.toLocaleString("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 4 });
const date = (at: string | number) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const base = "/api/admin";
const message = (e: unknown) => e instanceof Error ? e.message : "Could not load the account data.";
function actionLabel(entry: Entry) {
    switch (entry.action) {
        case "grant": return `Granted ${entry.details} searches`;
        case "revoke": return `Revoked up to ${Math.abs(Number(entry.details))} searches`;
        case "block": return "Blocked account";
        case "unblock": return "Unblocked account";
        default: return entry.details ? "Enabled unlimited searches" : "Disabled unlimited searches";
    }
}

/** A double click, a double tap or a held Enter key is one request, however fast the first one was answered. */
const once = {
    onClickCapture: (e: MouseEvent) => { if (e.detail > 1) { e.preventDefault(); e.stopPropagation(); } },
    onKeyDownCapture: (e: KeyboardEvent) => { if (e.repeat && e.key === "Enter") e.preventDefault(); },
};

function AccountDetails({ member, changed }: { member: Member; changed: () => void }) {
    const [history, setHistory] = useState<Search[] | null>(null);
    const [historyError, setHistoryError] = useState("");
    const [attempt, setAttempt] = useState(0);
    const [amount, setAmount] = useState("3");
    const [confirm, setConfirm] = useState("");
    const [busy, setBusy] = useState(false);
    const [notice, setNotice] = useState("");
    const pending = useRef<{ key: string; signature: string } | null>(null);
    useEffect(() => {
        const controller = new AbortController();
        setHistoryError("");
        request<Search[]>(base + "/accounts/" + member.id + "/searches", { signal: controller.signal })
            .then(data => { if (!controller.signal.aborted) setHistory(data); })
            .catch(e => { if (!controller.signal.aborted) setHistoryError(message(e)); });
        return () => controller.abort();
    }, [member.id, attempt]);
    const quantity = Number(amount);
    const valid = Number.isInteger(quantity) && quantity >= 1 && quantity <= 500;
    async function change(action: string, confirmed = false) {
        const credit = action === "grant" || action === "revoke";
        if (credit && !valid) return;
        const body = credit ? { searches: quantity } : action === "block" ? { blocked: member.status === "active" } : { unlimited: !member.unlimited };
        const signature = action + JSON.stringify(body);
        // These run only from the Confirm button. Pressing the first button again just leaves the question up.
        if (!confirmed && (action === "block" && body.blocked || credit && (quantity > 50 || action === "revoke"))) {
            setConfirm(action); setNotice(""); return;
        }
        if (pending.current?.signature !== signature) pending.current = { signature, key: crypto.randomUUID() };
        setBusy(true); setConfirm(""); setNotice("");
        try {
            await request(base + "/accounts/" + member.id + "/" + action, { method: "POST",
                headers: { "Content-Type": "application/json", "Idempotency-Key": pending.current.key }, body: JSON.stringify(body) });
            pending.current = null;
            setNotice("Change saved."); changed();
        } catch (e) { setNotice(message(e)); } finally { setBusy(false); }
    }
    return <section className={styles.details} aria-label="Account details">
        <h3>{member.email}</h3>
        <fieldset disabled={busy} className={styles.controls} {...once}><legend>Manage account</legend>
            <label>Searches <input type="number" min="1" max="500" value={amount} onChange={e => { setAmount(e.target.value); setConfirm(""); }} /></label>
            <button disabled={!valid} onClick={() => change("grant")}>Grant searches</button>
            <button disabled={!valid || !member.paid} onClick={() => change("revoke")}>Revoke searches</button>
            <button disabled={member.environmentUnlimited} onClick={() => change("unlimited")}>{member.environmentUnlimited ? "Unlimited via environment" : member.unlimited ? "Turn off unlimited" : "Allow unlimited"}</button>
            <button disabled={member.self} onClick={() => change("block")}>{member.status === "active" ? "Block account" : "Unblock account"}</button>
            {confirm && <div className={styles.confirm}><span>{confirm === "block" ? "Block this account and end its sessions?" :
                `${confirm === "grant" ? "Grant" : "Revoke up to"} ${quantity} searches for this account?`}</span>
                <button onClick={() => change(confirm, true)}>Confirm</button><button onClick={() => setConfirm("")}>Cancel</button></div>}
        </fieldset>
        <p role="status">{busy ? "Saving…" : notice}</p>
        <h4>Recent searches</h4>
        {historyError ? <p role="alert">{historyError} <button onClick={() => setAttempt(n => n + 1)}>Retry history</button></p> :
            !history ? <p>Loading searches…</p> : !history.length ? <p>No searches yet.</p> :
            <ul>{history.map(s => <li key={s.searchId}>{s.criteria} · {s.day} · {s.kind} · {money(s.providerUsd)}</li>)}</ul>}
    </section>;
}

export function AdminPanel({ onChange }: { onChange: () => void }) {
    const [data, setData] = useState<{ summary: Summary; members: Member[]; log: Entry[] } | null>(null);
    const [revision, setRevision] = useState(0);
    const [selected, setSelected] = useState("");
    const [query, setQuery] = useState("");
    const [error, setError] = useState("");
    useEffect(() => {
        const controller = new AbortController(), init = { signal: controller.signal, cache: "no-store" as const };
        setError("");
        Promise.all([request<Summary>(base + "/summary", init), request<Member[]>(base + "/accounts", init), request<Entry[]>(base + "/log", init)])
            .then(([summary, members, log]) => { if (!controller.signal.aborted) setData({ summary, members, log }); })
            .catch(e => { if (!controller.signal.aborted) setError(message(e)); });
        return () => controller.abort();
    }, [revision]);
    const members = data?.members.filter(m => m.email.toLowerCase().includes(query.trim().toLowerCase())) ?? [];
    const member = members.find(m => m.id === selected);
    const summary = data?.summary;
    return <section className={styles.panel}><h2>Admin</h2>
        {error && <p role="alert">{error} <button onClick={() => setRevision(n => n + 1)}>Retry</button></p>}
        {!data && !error && <p role="status">Loading accounts…</p>}
        {data && summary && <>
            <section><h3>Today <small>{summary.searchStartDay} · Central</small></h3>
                <dl className={styles.cards}>{Object.entries({
                    "Daily AI budget used or reserved": money(summary.sharedDailyBudget.committedUsd) + " of " + money(summary.sharedDailyBudget.limitUsd),
                    ...(typeof summary.sharedDailyBudget.setAsideUsd === "number" && {
                        "Spent today": money(summary.sharedDailyBudget.spentUsd!),
                        "Set aside, not spent": money(summary.sharedDailyBudget.setAsideUsd),
                    }),
                    Accounts: `${summary.totalAccounts} · ${summary.newAccounts} new`, "Free searches": summary.freeSearches,
                    "Paid searches": summary.paidSearches, "Unlimited searches": summary.unlimitedSearches,
                    "AI cost of these searches": money(Object.values(summary.settledUsd).reduce((a, b) => a + b, 0))
                }).map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
                <p><small>The daily budget is shared with grades{FLIP_SHOWN && ", flips"} and test runs on your computer, and includes money set aside but never spent. So it runs higher than the cost of the searches here.</small></p>
                <small>AI cost by search type · {Object.entries(summary.settledUsd).map(([kind, value]) => kind + " " + money(value)).join(" · ")}</small>
            </section>
            <section><h3>Accounts</h3><label className={styles.filter}>Filter by email<input type="search" value={query} onChange={e => setQuery(e.target.value)} /></label>
                <table><thead><tr>{["Account", "Last sign-in", "Free today", "Paid balance", "Unlimited", "Status", "Searches · 7 days"].map(k => <th key={k}>{k}</th>)}</tr></thead>
                    <tbody>{members.map(m => <tr key={m.id} data-selected={m.id === selected} onClick={() => setSelected(m.id)}>
                        <th scope="row"><button aria-expanded={m.id === selected} onClick={e => { e.stopPropagation(); setSelected(m.id === selected ? "" : m.id); }}>{m.email}</button></th>
                        {[["Last sign-in", date(m.lastSignInAt)], ["Free today", m.freeUsed ? "Used" : "Unused"], ["Paid balance", m.paid],
                            ["Unlimited", m.unlimited ? "Yes" : "No"], ["Status", m.status], ["Searches · 7 days", m.recentCount]].map(([label, value]) =>
                            <td key={label} data-label={label}>{value}</td>)}</tr>)}</tbody></table>
                {!members.length && <p>No matching accounts.</p>}
                {member && <AccountDetails key={member.id} member={member} changed={() => { setRevision(n => n + 1); onChange(); }} />}
            </section>
            <section><h3>Recent admin actions</h3>{data.log.length ? <ol className={styles.log}>{data.log.map(e => <li key={e.operationId}>
                <strong>{actionLabel(e)}</strong> · {data.members.find(m => m.id === e.targetAccountId)?.email ?? "Unknown account"} <small>{date(e.at)}</small>
            </li>)}</ol> : <p>No admin actions yet.</p>}</section>
        </>}
    </section>;
}
