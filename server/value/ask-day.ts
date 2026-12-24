import { CONDITION_CODES, type ConditionCode } from "../../shared/photo-grade.ts";
import type { CardPrinting } from "../../shared/market-value.ts";
import { currentOffers, resolved, utc, type ObservedAsk } from "./ask-evidence.ts";
import { digest, type Observation } from "../db/observations.ts";
import { SUMMARY_MAX_AGE_MS } from "../ebay/listings.ts";

interface Run { mode: "market" | "copy"; printing: CardPrinting; condition: ConditionCode | "Mint" | "any";
    asOf: string | null; destination: string; asks: readonly ObservedAsk[] }
export function summarizeAsks(run: Run) {
    const { printing:p, asOf, condition } = run;
    const cutoff = utc(asOf);
    if (run.mode !== "market" || !asOf || !Number.isFinite(cutoff) || !resolved(p) ||
        condition === "any" || condition !== "Mint" && !CONDITION_CODES.includes(condition)) return null;
    const { offers } = currentOffers(p,run.asks,cutoff,run.destination,undefined,{ maxAge:SUMMARY_MAX_AGE_MS, searchPage:true });
    // A day's summary may use the price from the search page, up to an hour old. Only the finalists get a second read, and
    // they were chosen for good value, so finalists alone would make the market look cheaper than it is.
    // Use all verified offers, before picks and before the three-seller limit of the comparison model.
    const cents = (n: number) => Math.round(100*n);
    const ordered = offers.filter(a => (condition === "Mint" ? a.band === "NM" && a.mint : a.band === condition) && a.shipping !== null &&
        cents(a.price) + cents(a.shipping) === cents(a.total)).sort((a,b) =>
        cents(a.total)-cents(b.total) || (a.id === b.id ? 0 : a.id < b.id ? -1 : 1));
    if (!ordered.length) return null;
    const unique = new Map<string, typeof ordered[number]>();
    for (const offer of ordered) if (!unique.has(offer.seller)) unique.set(offer.seller,offer);
    const copies = [...unique.values()];
    const middleOf = (values: number[]) => {
        const sorted = values.sort((a,b) => a-b);
        return Math.round((sorted[Math.floor((sorted.length-1)/2)] + sorted[Math.floor(sorted.length/2)]) / 2);
    };
    const middle = middleOf(copies.map(a => cents(a.price))) / 100;
    // How long copies have sat unsold: a price nobody has taken for weeks says more than one listed today. Whole days only.
    const waited = copies.map(a => Math.floor((cutoff - Date.parse(a.listedAt ?? "")) / 86_400_000)).filter(days => days >= 0);
    const lowestDays = Math.floor((cutoff - Date.parse(ordered[0].listedAt ?? "")) / 86_400_000);
    const {catalogId,name,set,number,variant,finish} = p;
    const edition = p.edition ?? "unlimited";
    return { kind:"ask-day",version:1,day:asOf.slice(0,10),asOf,printing:{catalogId,name,set,number,variant,edition,finish},
        condition,lowest:ordered[0].price,middle,sellers:copies.length,
        // Delivered totals sit beside the item prices, never in place of them.
        lowestTotal:ordered[0].total,middleTotal:middleOf(copies.map(a => cents(a.total))) / 100,
        lowestDays:lowestDays >= 0 ? lowestDays : null,middleDays:waited.length ? middleOf(waited) : null,daysKnown:waited.length };
}

/** How much of the search the row rests on: eBay's count of results, the listings we loaded, and those never looked at. */
export interface AskSupply { found: number; loaded: number; unchecked: number }
/** The search's own price limits. They cut off the market, so such a row never replaces a full day's row. */
export interface AskLimits { min: number | null; max: number | null }
export type AskSummary = NonNullable<ReturnType<typeof summarizeAsks>> & { supply?: AskSupply; limits?: AskLimits };

/** One row per printing, condition and UTC day, and per price range when the search set one. A later search the same day replaces it. */
export function askDayObservation(row: AskSummary): Observation {
    const { kind, version, day, printing: p, condition, limits } = row;
    return { table: "value_snapshots", key: digest(JSON.stringify([kind, version, p.catalogId, p.set, p.number, p.variant,
        p.finish, p.edition, condition, day, ...(limits ? [limits.min, limits.max] : [])])), data: { ...row } };
}
