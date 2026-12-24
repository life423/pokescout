import type { FlipMarket } from "../../../../shared/calculators/market.ts";
import styles from "./Flips.module.css";

/** Slim pinned bar: candidates → under max buy → photo check, with Stop. */
export function FlipProgress({ market, onStop }: { market: FlipMarket | null; onStop: () => void }) {
    const funnel = market?.funnel ?? { candidates: 0, underMaxBuy: 0, photoCheck: 0, verified: 0 };
    const steps = [
        ["Candidates", funnel.candidates],
        ["Under max buy", funnel.underMaxBuy],
        ["Photo check", funnel.photoCheck],
    ] as const;
    const done = funnel.verified;
    return <div className={styles.progress} role="status">
        <div className={styles.progressTrack} aria-hidden="true"><i style={{ width: `${Math.min(100, (funnel.photoCheck + funnel.underMaxBuy + funnel.candidates) ? 35 + done * 10 : 12)}%` }} /></div>
        <p>{steps.map(([label, count]) => `${label} ${count}`).join(" → ")}{done ? ` → ${done} flip${done === 1 ? "" : "s"}` : ""}</p>
        <button type="button" className={styles.secondary} onClick={onStop}>Stop</button>
    </div>;
}
