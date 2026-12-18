import { withSavedProviderEvidence } from "./saved-provider-evidence.ts";

// Development replay: run saved searches through the whole app without
// spending eBay quota. It cannot be turned on in production.
//
//   POKESCOUT_REPLAY=events    re-streams a recorded search's events ($0)
//   POKESCOUT_REPLAY=pipeline  feeds a recorded search's listings through
//                              today's server workflow, reusing saved evidence
//   POKESCOUT_REPLAY_AI=live   lets either mode call the AI (photos come from
//                              eBay's image service, never the Browse API)
//   POKESCOUT_REPLAY_SPEED=4   events mode playback speed; 0 is instant
//   POKESCOUT_RECORD_SEARCHES=off  stops development recording

export type ReplayMode = "off" | "events" | "pipeline";

/** Hosting markers: a process carrying any of these is never a local development server. */
const HOSTED = ["WEBSITE_INSTANCE_ID", "WEBSITE_SITE_NAME", "CONTAINER_APP_NAME", "FUNCTIONS_WORKER_RUNTIME", "KUBERNETES_SERVICE_HOST"];

export function isDevelopmentProcess(env: NodeJS.ProcessEnv = process.env): boolean {
    return env.NODE_ENV !== "production" && !HOSTED.some(name => env[name]);
}

let warned = false;
export function replayMode(env: NodeJS.ProcessEnv = process.env): ReplayMode {
    const asked = env.POKESCOUT_REPLAY?.trim().toLowerCase();
    if (!asked || asked === "off" || asked === "0") return "off";
    if (!isDevelopmentProcess(env)) {
        if (!warned) { warned = true; console.error("POKESCOUT_REPLAY is ignored outside local development."); }
        return "off";
    }
    if (asked === "events" || asked === "pipeline") return asked;
    throw new Error(`POKESCOUT_REPLAY must be "events" or "pipeline", not "${asked}".`);
}

/** Saved answers only, unless POKESCOUT_REPLAY_AI=live asks for fresh AI. */
export const replayAiLive = (env: NodeJS.ProcessEnv = process.env) => replayMode(env) !== "off" && env.POKESCOUT_REPLAY_AI?.trim().toLowerCase() === "live";
/** Replay that may only reuse saved AI answers. Answers recorded before the price ceiling and the smaller
 * first-look photos were made for full-size photos and the full list of copies, so replay asks the same way. */
export const replaySavedAiOnly = (env: NodeJS.ProcessEnv = process.env) => replayMode(env) !== "off" && !replayAiLive(env);

export function replaySpeed(env: NodeJS.ProcessEnv = process.env): number {
    const speed = Number(env.POKESCOUT_REPLAY_SPEED ?? 4);
    return Number.isFinite(speed) && speed >= 0 ? speed : 4;
}

/** Recording is a development aid: off in production, in tests and while replaying. */
export function recordingEnabled(env: NodeJS.ProcessEnv = process.env): boolean {
    return isDevelopmentProcess(env) && !env.NODE_TEST_CONTEXT && replayMode(env) === "off" && env.POKESCOUT_RECORD_SEARCHES?.trim().toLowerCase() !== "off";
}

export class ReplayBlockedError extends Error {
    constructor(message = "Replay mode makes no eBay API calls, and this search's saved data does not cover that request.") { super(message); this.name = "ReplayBlockedError"; }
}

/** Every eBay API call passes here first. Replay never reaches eBay, whatever the cache holds. */
export function assertEbayApiAllowed(): void {
    if (replayMode() !== "off") throw new ReplayBlockedError();
}

/** While replaying, saved responses are served whatever their age: the world as it was recorded. */
export const replayIgnoresCacheAge = () => replayMode() !== "off";

// Free public catalog lookups may still run. Every paid or rate-limited
// provider is limited to what was already saved, so replay costs nothing.
// eBay's API is refused outright by assertEbayApiAllowed before this check,
// so what still asks for "EBAY" here is its public photo service: saved
// photo answers are found by the photos themselves, and photos use no quota.
const FREE_PROVIDERS = new Set(["TCGDEX", "EBAY"]);
const missed = new Set<string>();

/** Runs request work under replay's provider rules. Outside replay it only calls work. */
export function withReplayProviders<T>(work: () => T): T {
    if (replayMode() === "off" || replayAiLive()) return work();
    return withSavedProviderEvidence(provider => {
        if (FREE_PROVIDERS.has(provider)) return true;
        if (!missed.has(provider)) { missed.add(provider); console.warn(`Replay: ${provider} has no saved answer for a request; it was not sent.`); }
    }, work);
}

export function replayStatus() {
    const mode = replayMode();
    return { mode, ai: replayAiLive() ? "live" as const : "saved" as const, speed: replaySpeed() };
}
