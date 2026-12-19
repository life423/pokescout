import type { SniperJob } from "../../shared/sniper.ts";

/**
 * The hosted app scales to zero a few minutes after its last request, and a sleeping app can't
 * fire a snipe. While any snipe is scheduled, the app visits its own public /healthz (the one
 * path outside the sign-in gate) often enough that the platform keeps it running. It stops once
 * nothing is pending, so an idle app still sleeps. Local installs (no public origin) skip this.
 */
export const KEEP_AWAKE_MS = 120_000; // Azure Container Apps scales in after 300 s without requests.

const pending = (job: SniperJob) => job.status === "ARMED" || job.status === "SUBMITTING";

export function keepAwakeWhileArmed({ origin, list, signal, ping = (url: string) => fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(20_000)]) }), every = KEEP_AWAKE_MS }: {
    origin: URL | null;
    list: () => Promise<SniperJob[]>;
    signal: AbortSignal;
    ping?: (url: string) => Promise<unknown>;
    every?: number;
}) {
    if (!origin || signal.aborted) return;
    const url = new URL("/healthz", origin).href;
    const visit = async () => {
        try { if ((await list()).some(pending)) await ping(url); }
        catch (error) { if (!signal.aborted) console.error("Sniper keep-awake visit failed:", error instanceof Error ? error.message : error); }
    };
    const timer = setInterval(() => void visit(), every);
    signal.addEventListener("abort", () => clearInterval(timer), { once: true });
    void visit();
}
