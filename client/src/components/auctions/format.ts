const dollars = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 0 });
const cents = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });

/** Whole dollars for predictions and sold values; cents for live bids and shipping. */
export const wholeDollars = (value: number) => dollars.format(Math.round(value));
export const money = (value: number) => cents.format(value);

export function timeLeft(endTime: string, now: number): string {
    const minutes = Math.floor((Date.parse(endTime) - now) / 60_000);
    if (minutes < 1) return "Ending now";
    if (minutes < 60) return `${minutes}m left`;
    return `${Math.floor(minutes / 60)}h ${minutes % 60}m left`;
}

/** Inside the last three hours an auction's time chip turns pink. */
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
