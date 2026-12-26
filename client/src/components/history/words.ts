import { listingsShown, type HistoryEntry, type HistoryKind } from "../../../../shared/history.ts";
import { PHOTO_GRADES_SHOWN } from "../../../../shared/photo-grades.ts";

/** What the page is called everywhere: its title, the menu, the top bar and the way back from an opened one. */
export const HISTORY_NAME = "Recent cards";
export const KINDS: Record<HistoryKind, { short: string; long: string; icon: "search" | "value" | "flip" | "grade" }> = {
    find: { short: "Find", long: "Find a card", icon: "search" }, value: { short: "Value", long: "Check value", icon: "value" },
    flip: { short: "Flip", long: "Flip a card", icon: "flip" }, grade: { short: "Grade", long: "Grade a card", icon: "grade" },
};
/** $412.50, and $428 without its cents. */
export const price = (cents: number) => (cents / 100).toLocaleString("en-US", { style: "currency", currency: "USD", minimumFractionDigits: cents % 100 ? 2 : 0 });
export const count = (n: number, thing: string) => `${n.toLocaleString("en-US")} ${thing}${n === 1 ? "" : "s"}`;

const midnight = (at: Date) => new Date(at.getFullYear(), at.getMonth(), at.getDate()).getTime();
/** Today, Yesterday, December 20, and the year once it isn't this one. */
export function dayText(iso: string, now = new Date()): string {
    const at = new Date(iso), days = Math.round((midnight(now) - midnight(at)) / 86_400_000);
    return days <= 0 ? "Today" : days === 1 ? "Yesterday" : at.toLocaleDateString("en-US", { month: "long", day: "numeric", ...at.getFullYear() !== now.getFullYear() && { year: "numeric" } });
}
export const timeText = (iso: string) => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
export function checkedText(iso: string, verb = "Checked", now = new Date()): string {
    const day = dayText(iso, now);
    return `${verb} ${day === "Today" || day === "Yesterday" ? day.toLowerCase() : day} at ${timeText(iso)}`;
}

/** What a recheck left of a search's deals. `bestCents` is the lowest price among them; `best` says it's the best pick's. */
export interface Left { count: number; bestCents: number | null; best: boolean }
/** A row's number, what it is, and the line under the card's name. A card with both lookups leads with deals while they may be shown, then with its price. */
export function rowText({ result, detail, at, also }: HistoryEntry, left?: Left, now = Date.now()): { figure: string; note: string; line: string } {
    switch (result.kind) {
        case "find": {
            if (!result.copies) return also?.result.kind === "value" ? rowText(also) : { figure: "No match", note: "", line: detail };
            if (listingsShown(at, now)) {
                if (left) return left.bestCents === null ? { figure: "0 deals", note: "all gone", line: detail } : { figure: price(left.bestCents), note: left.best && left.count > 1 ? `best of ${left.count} left` : `${left.count} left`, line: detail };
                if (result.bestCents !== null) return { figure: price(result.bestCents), note: result.copies === 1 ? "only match" : `best of ${result.copies}`, line: detail };
            }
            return also?.result.kind === "value" && figureOf(also.result) ? rowText(also) : { figure: count(result.copies, "deal"), note: "out of date", line: detail };
        }
        case "auctions": return { figure: count(result.auctions, "auction"), note: result.windowHours ? `within ${count(result.windowHours, "hour")}` : "", line: detail };
        case "unfinished": return { figure: "Didn't finish", note: "", line: detail };
        case "value": {
            const deals = also?.result.kind === "find" && also.result.copies > 0 && listingsShown(also.at, now), priced = figureOf(result);
            if (deals) return rowText(also, left, now);
            return priced ? { figure: price(priced[0]), note: priced[1], line: detail } : { figure: "No price", note: "", line: detail };
        }
        case "flip": return result.bestProfitCents === null || !result.flips ? { figure: "0 flips", note: "", line: detail || "Nothing met your goals" }
            : { figure: `+${price(result.bestProfitCents)}`, note: "best flip", line: [detail, `${count(result.flips, "flip")} found`].filter(Boolean).join(" · ") };
        case "grade": return !PHOTO_GRADES_SHOWN ? { figure: result.condition ?? "Graded", note: "", line: detail } : { figure: `PSA ${result.psa ?? "–"}`, note: `CGC ${result.cgc ?? "–"}`, line: detail };
    }
}
/** The price a value check leads with, and whose it is. */
const figureOf = (result: Extract<HistoryEntry["result"], { kind: "value" }>): [number, string] | null => result.pokescoutCents != null ? [result.pokescoutCents, "Pokescout price"]
    : result.tcgplayerCents !== null ? [result.tcgplayerCents, "TCGplayer"] : result.estimateCents !== null ? [result.estimateCents, "eBay sales"] : null;

export const LAST_FEW = 3;
/** The newest few, with a card looked up the same way twice shown once. */
export function latest(entries: HistoryEntry[]): HistoryEntry[] {
    const seen = new Map<string, HistoryEntry>();
    for (const entry of entries) {
        // An auction search that doesn't say all it asked for may be a different one.
        const key = entry.result.kind === "auctions" ? entry.same ?? entry.id : JSON.stringify([entry.kind, entry.name, entry.detail, entry.limits]);
        if (!seen.has(key)) seen.set(key, entry);
    }
    return [...seen.values()].slice(0, LAST_FEW);
}
