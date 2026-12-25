import type { AuctionCard, AuctionRequest } from "../../../../shared/auctions/types.ts";
import { CONDITION_NAMES } from "../../../../shared/photo-grade.ts";

const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const cents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** Whole dollars for predictions and sold values; cents for live bids and shipping. */
export const wholeDollars = (value: number) => dollars.format(Math.round(value));
export const money = (value: number) => cents.format(value);

export function timeLeft(endTime: string, now: number): string {
    const minutes = Math.floor((Date.parse(endTime) - now) / 60_000);
    if (minutes < 1) return "Ending now";
    if (minutes < 60) return `${minutes}m left`;
    const hours = Math.floor(minutes / 60);
    return hours < 24 ? `${hours}h ${minutes % 60}m left` : `${Math.floor(hours / 24)}d ${hours % 24}h left`;
}

/** Inside the last three hours the countdown gets greater emphasis. */
export const endingSoon = (endTime: string, now: number) => Date.parse(endTime) - now < 3 * 3_600_000;

/** "9:42 PM", "tomorrow at 2:15 PM" or "Tue, Dec 22 at 2:15 PM", in the viewer's time zone. */
export function endsAt(endTime: string, now: number): string {
    const end = new Date(endTime), today = new Date(now);
    const time = end.toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
    const day = (date: Date) => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
    const days = Math.round((day(end) - day(today)) / 86_400_000);
    if (days <= 0) return time;
    if (days === 1) return `tomorrow at ${time}`;
    return `${end.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" })} at ${time}`;
}

export function readableCondition(code: string) {
    const text = Object.hasOwn(CONDITION_NAMES, code) ? CONDITION_NAMES[code as keyof typeof CONDITION_NAMES] : code;
    const words = text.toLowerCase().replaceAll("-", " ");
    return words.charAt(0).toUpperCase() + words.slice(1);
}

/** Always describe the request that produced these results. The form may already contain edits. */
export function submittedCard({ criteria: c }: AuctionRequest): string {
    const condition = c.grader && c.grader !== "raw" ? [c.grader, c.grade].filter(Boolean).join(" ")
        : c.condition && c.condition !== "any" ? readableCondition(c.condition) : "Any condition";
    const edition = c.edition === "first-edition" ? "1st Edition" : c.edition && c.edition !== "any" ? readableCondition(c.edition) : "Any edition";
    const finish = c.finish && c.finish !== "any" ? c.finish.charAt(0).toUpperCase() + c.finish.slice(1) : "Any finish";
    return [c.name, c.set, c.number, c.year, finish, edition, condition].filter(Boolean).join(" · ");
}

export function quoteStatus(auction: AuctionCard, now: number) {
    const time = Date.parse(auction.evidence?.quoteAt ?? "");
    if (!Number.isFinite(time) || time > now) return "Bid time unavailable";
    if (now - time > 5 * 60_000) return "Bids may have changed";
    return null;
}

/** The generic listing price can be Buy It Now. Only show a native bid
 * or an explicit minimum: fresh, or the starting price of an auction nobody had bid on. */
export function displayBid(auction: AuctionCard, now: number) {
    const { evidence, currentBid, nextBid } = auction;
    const status = quoteStatus(auction, now);
    const count = evidence?.bidCountKnown ? auction.bids : null;
    const current = evidence?.hasCurrentBid && Number.isFinite(currentBid) && currentBid > 0 ? currentBid : null;
    const source = evidence?.nextSource;
    const next = !status && (source === "listing" || source === "calculated" && current !== null) &&
        Number.isFinite(nextBid) && nextBid > 0 && (current === null || nextBid > current) ? nextBid : null;
    // Nobody had bid: the minimum is the seller's starting price, still worth showing once the read is old.
    if (count === 0 && source === "listing" && Number.isFinite(nextBid) && nextBid > 0)
        return { label: "Starting price", amount: nextBid, next: null, count, status };
    if (current === null) return { label: next ? "Minimum bid" : "Bid", amount: next, next: null, count, status };
    return { label: status ? "Last seen bid" : "Current bid", amount: current, next, count, status };
}

export function supportedForecast(auction: AuctionCard) {
    const amount = auction.predicted;
    if (auction.evidence?.forecast !== "supported" || amount === null || !Number.isFinite(amount) || amount <= 0) return null;
    const range = auction.range;
    return { amount, range: range && range.low > 0 && range.low <= amount && range.high >= amount && Number.isFinite(range.high) ? range : null };
}
