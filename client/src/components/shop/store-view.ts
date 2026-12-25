import { percent, usd, type Cents } from "../../../../shared/shop/money.ts";
import type { ShopOffer } from "../../../../shared/shop/offer.ts";

/** Dollars as typed ("$1,250", "45.5") to cents above zero, or null for anything else. */
export function parseDollars(text: string): Cents | null {
    const clean = text.replace(/[$,\s]/g, "");
    if (!/^\d+(\.\d{1,2})?$/.test(clean)) return null;
    const [whole, cents = ""] = clean.split(".");
    const value = Number(whole) * 100 + Number(cents.padEnd(2, "0"));
    return Number.isSafeInteger(value) && value > 0 ? value : null;
}

export type VerdictTone = "good" | "neutral" | "stop";

/** What the sheet shows for an offer: one verdict line, one big number with its label, the most to pay, one sentence. */
export interface OfferView {
    line: string | null;
    tone: VerdictTone;
    bigLabel: string;
    bigCents: Cents;
    mostCents: Cents;
    sentence: string;
}

const share = (part: number, whole: number) => percent(Math.round((part / whole) * 100) / 100);

export function offerView(offer: ShopOffer, bandLabel: string): OfferView {
    const most = offer.walkAwayCents, open = offer.openingCents;
    const source = offer.walkAwayFrom === "buy-now" ? `cheapest ${bandLabel} copy on eBay` : "Pokescout price";
    const under = `${usd(open)} is ${share(most - open, most)} under the ${usd(most)} ${source}.`;
    const shop = offer.shopPriceCents;
    switch (offer.verdict) {
        case "no-shop-price":
            return { line: null, tone: "neutral", bigLabel: "Open at", bigCents: open, mostCents: most, sentence: `${under} Type the shop's price for a verdict.` };
        case "buy":
            return { line: "Buy it", tone: "good", bigLabel: "Pay", bigCents: shop!, mostCents: most, sentence: `The shop's ${usd(shop!)} is already at or under a fair opening offer.` };
        case "fair":
            return { line: "Fair to pay", tone: "good", bigLabel: "Start at", bigCents: open, mostCents: most,
                sentence: shop === most ? `The shop's ${usd(shop!)} is the same as the ${source}, so paying it is fair if they won't come down.`
                    : `The shop's ${usd(shop!)} is already under the ${source}, so paying it is fair if they won't come down.` };
        case "counter":
            return { line: "Counter", tone: "neutral", bigLabel: "Start at", bigCents: open, mostCents: most, sentence: `${under} The shop is asking ${usd(shop!)}, ${share(shop! - most, most)} more.` };
        case "walk-away":
            return { line: "Walk away", tone: "stop", bigLabel: "Worth at most", bigCents: most, mostCents: most,
                sentence: `The shop is asking ${usd(shop!)}, ${share(shop! - most, most)} over the ${usd(most)} ${source}. That's too far over to counter.` };
    }
}

/** "2 min ago", "3 hours ago", for when the eBay copies were checked. */
export function ago(iso: string, now: number): string {
    const minutes = Math.max(0, Math.round((now - Date.parse(iso)) / 60_000));
    if (minutes < 1) return "just now";
    if (minutes < 60) return `${minutes} min ago`;
    const hours = Math.round(minutes / 60);
    return hours < 24 ? `${hours} ${hours === 1 ? "hour" : "hours"} ago` : `${Math.round(hours / 24)} days ago`;
}

/** "2:00 AM" in the buyer's own time zone. */
export const clock = (iso: string): string => new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
