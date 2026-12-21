import type { SniperJob } from "../sniper.ts";

export type SnipeOutcome = "WON" | "OUTBID" | "BID_TOO_LOW" | "ENDED";
export interface SnipeGroupView { id: string; name: string; winLimit: number; jobIds: string[] }

/** The colour family a status chip uses; each has its own shape so colour never carries it alone. */
export type ChipTone = "scheduled" | "firing" | "won" | "lost" | "warn" | "quiet";
export interface SnipeChip { tone: ChipTone; label: string; detail?: string }

/** One status for the list, combining the scheduler's state with the result after the auction closed. */
export function snipeChip(job: SniperJob, outcome: SnipeOutcome | undefined, now: number, cancelledByGroup = false): SnipeChip {
    if (outcome === "WON") return { tone: "won", label: "Won" };
    if (outcome === "OUTBID") return { tone: "lost", label: "Outbid" };
    if (outcome === "BID_TOO_LOW") return { tone: "lost", label: "Bid too low", detail: "The price passed your maximum before the snipe fired." };
    // A placed bid whose result eBay never confirmed: checking has stopped, so send the user to eBay.
    if (outcome === "ENDED" && job.status === "SUBMITTED") return { tone: "warn", label: "Check eBay", detail: "We couldn’t read the result from eBay. Check the auction there." };
    switch (job.status) {
        case "ARMED": return { tone: "scheduled", label: "Scheduled" };
        case "SUBMITTING": return { tone: "firing", label: "Bidding" };
        case "SUBMITTED": return Date.parse(job.quote.endTime) > now ? { tone: "firing", label: "Bid placed" } : { tone: "quiet", label: "Checking result" };
        case "REMINDER": return Date.parse(job.quote.endTime) > now ? { tone: "warn", label: "Bid now" } : { tone: "quiet", label: "Ended" };
        case "UNCERTAIN": return { tone: "warn", label: "Check eBay", detail: job.message };
        case "SKIPPED": return { tone: "warn", label: "Skipped", detail: job.message };
        case "CANCELLED": return { tone: "quiet", label: cancelledByGroup ? "Group done" : "Cancelled", detail: cancelledByGroup ? "Your group already won what it needed." : undefined };
    }
}

/** Live snipes first (soonest ending first), then finished ones (most recent first). */
export function sortSnipes(jobs: SniperJob[], now: number): SniperJob[] {
    const live = (job: SniperJob) => job.status === "ARMED" || job.status === "SUBMITTING" || (job.status === "REMINDER" && Date.parse(job.quote.endTime) > now);
    return [...jobs].sort((a, b) => {
        const la = live(a), lb = live(b);
        if (la !== lb) return la ? -1 : 1;
        return la ? Date.parse(a.quote.endTime) - Date.parse(b.quote.endTime) : Date.parse(b.quote.endTime) - Date.parse(a.quote.endTime);
    });
}

/** A group's progress: wins so far, how many snipes are still waiting, and whether it is complete. */
export function groupProgress(group: SnipeGroupView, jobs: SniperJob[], outcomes: Map<string, SnipeOutcome>) {
    const members = jobs.filter(job => group.jobIds.includes(job.id));
    const won = members.filter(job => outcomes.get(job.id) === "WON").length;
    const waiting = members.filter(job => job.status === "ARMED" || job.status === "SUBMITTING").length;
    return { won, waiting, total: members.length, done: won >= group.winLimit };
}

/** "2h 05m", "4m 09s", "12s", or "Ended". */
export function timeLeft(endTime: string, now: number): string {
    const seconds = Math.max(0, Math.ceil((Date.parse(endTime) - now) / 1000));
    if (!seconds) return "Ended";
    const days = Math.floor(seconds / 86400), hours = Math.floor(seconds / 3600) % 24, minutes = Math.floor(seconds / 60) % 60, rest = seconds % 60;
    if (days) return `${days}d ${hours}h`;
    if (hours) return `${hours}h ${String(minutes).padStart(2, "0")}m`;
    if (minutes) return `${minutes}m ${String(rest).padStart(2, "0")}s`;
    return `${rest}s`;
}
