/** From 104 finished searches on December 23 to 26: half of the ungraded ones took under 2:14 and 8 in 10 under 3:08, graded ones 0:27 and 0:54. */
export const USUAL = { raw: { words: "2 to 3 min", slowMs: 195_000 }, graded: { words: "under 1 min", slowMs: 75_000 } } as const;

/** 0:48, 3:07 */
export const clockText = (ms: number) => { const seconds = Math.floor(ms / 1000); return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`; };
/** "48 seconds", "2 min 51 s", "3 min" */
export function tookText(ms: number): string {
    const seconds = Math.max(1, Math.round(ms / 1000)), minutes = Math.floor(seconds / 60), rest = seconds % 60;
    return !minutes ? `${seconds} second${seconds === 1 ? "" : "s"}` : `${minutes} min${rest ? ` ${rest} s` : ""}`;
}
