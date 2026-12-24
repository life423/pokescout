import { useEffect, useState } from "react";
import { request } from "../../api";
import styles from "./ReplayBanner.module.css";

type ReplayState = { mode: "off" } | {
    mode: "events" | "pipeline";
    ai: "saved" | "live";
    speed: number;
    recordings: { file: string; label: string; recordedAt: string; listings: number; status: string }[];
};

/** Development replay only. The server reports mode "off" everywhere else, including production. */
export function ReplayBanner() {
    const [state, setState] = useState<ReplayState | null>(null);
    useEffect(() => {
        const abort = new AbortController();
        request<ReplayState>("/api/dev/replay", { signal: abort.signal }).then(setState, () => {});
        return () => abort.abort();
    }, []);
    if (!state || state.mode === "off") return null;
    const what = state.mode === "events" ? `recorded results${state.speed ? ` at ${state.speed}× speed` : ", instantly"}` : "recorded listings through today’s checks";
    const cost = state.ai === "live" ? "AI runs live on saved photos" : "saved AI answers only, $0";
    return <aside className={styles.banner} aria-label="Replay mode">
        <p><strong>Replay mode</strong> · No eBay calls · Plays {what} · {cost}</p>
        <details className={styles.saved}>
            <summary>{state.recordings.length ? `${state.recordings.length} recorded search${state.recordings.length === 1 ? "" : "es"}` : "No recorded searches yet"}</summary>
            {state.recordings.length ? <ul>
                {state.recordings.map(item => <li key={item.file}>{item.label} <span>{new Date(item.recordedAt).toLocaleString([], { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })} · {item.listings} listings</span></li>)}
            </ul> : <p>Run searches with replay off to record them. Search the same card here to replay one.</p>}
        </details>
    </aside>;
}
