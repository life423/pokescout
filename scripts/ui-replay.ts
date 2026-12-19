import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";

// The UI check's spending guard. PKMNPrices credits and AI reads cost Andrew money, so every answer of a route that can
// spend them (all of /api/value, the card scan included) is recorded and played back. An answer not yet recorded fails
// the run unless live use is switched on, and then only `max` are worked out live in one run.

/** Routes whose answers can spend credits: every one goes through the replay. */
export const spends = (pathname: string) => pathname === "/api/value" || pathname.startsWith("/api/value/");

export function createReplay({ dir, live, max }: { dir: string; live: boolean; max: number }) {
    mkdirSync(dir, { recursive: true });
    // A caller can lower the allowance but cannot raise it or disable it with NaN.
    const limit = Number.isSafeInteger(max) && max >= 0 ? Math.min(max, 20) : 0;
    let liveAnswers = 0;
    return async function recorded<T>(key: string, work: () => Promise<T>): Promise<T> {
        const file = path.join(dir, `${createHash("sha256").update(key).digest("hex").slice(0, 24)}.json`);
        if (existsSync(file)) return JSON.parse(readFileSync(file, "utf8")) as T;
        const what = key.length > 160 ? `${key.slice(0, 160)}…` : key;
        if (!live) throw new Error(`Not recorded, and UI_LIVE isn't 1, so nothing was spent: ${what}`);
        if (++liveAnswers > limit) throw new Error(`More than ${limit} live answers in one run; stopped to save credits: ${what}`);
        const answer = await work();
        writeFileSync(file, JSON.stringify(answer));
        return answer;
    };
}
