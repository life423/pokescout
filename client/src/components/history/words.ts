import type { HistoryEntry, HistoryKind } from "../../../../shared/history.ts";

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

/** A row's number, what it is, and the line under the card's name. */
export function rowText({ result, detail }: HistoryEntry): { figure: string; note: string; line: string } {
    switch (result.kind) {
        case "find": return result.bestCents === null ? { figure: "No match", note: "", line: detail }
            : { figure: price(result.bestCents), note: result.copies === 1 ? "only match" : `best of ${result.copies}`, line: detail };
        case "auctions": return { figure: count(result.auctions, "auction"), note: `within ${count(result.windowHours, "hour")}`, line: detail };
        case "value": {
            const [cents, note] = result.pokescoutCents != null ? [result.pokescoutCents, "Pokescout price"] : result.tcgplayerCents !== null ? [result.tcgplayerCents, "TCGplayer"] : [result.estimateCents, "eBay sales"];
            return cents === null ? { figure: "No price", note: "", line: detail } : { figure: price(cents), note, line: detail };
        }
        case "flip": return result.bestProfitCents === null || !result.flips ? { figure: "0 flips", note: "", line: detail || "Nothing met your goals" }
            : { figure: `+${price(result.bestProfitCents)}`, note: "best flip", line: [detail, `${count(result.flips, "flip")} found`].filter(Boolean).join(" · ") };
        case "grade": return { figure: `PSA ${result.psa ?? "–"}`, note: `CGC ${result.cgc ?? "–"}`, line: detail };
    }
}
