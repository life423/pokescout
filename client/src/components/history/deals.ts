import { conditionNames, type CardSearchRequest } from "../../../../shared/card-search.ts";
import type { CopyNow, HistoryEntry, PastCopy, PastSearch } from "../../../../shared/history.ts";
import type { SearchStart } from "../find/CardSearch.tsx";
import { count, price } from "./words.ts";

type Saved = Extract<PastSearch, { kind: "value" }>["value"];

export interface DealsNow {
    /** What is still for sale, in the search's order. `change` is how far its price moved, in cents. */
    left: { copy: PastCopy; change: number }[];
    gone: number; changed: number;
    /** Every one that is left was read just now. */
    read: boolean;
    /** The first one is still the best: nothing about the prices could have put another ahead of it. */
    best: boolean;
}
/** The copies a recent search showed, as eBay has them now. One it couldn't read keeps the price it had, which is under six hours old. */
export function dealsNow(copies: readonly PastCopy[], now: readonly CopyNow[]): DealsNow {
    const states = new Map(now.map(copy => [copy.itemId, copy])), of = (copy: PastCopy) => states.get(copy.itemId)?.state ?? "unknown";
    const left = copies.filter(copy => of(copy) === "here" || of(copy) === "unknown").map(copy => {
        const seen = states.get(copy.itemId), totalCents = seen?.state === "here" ? seen.totalCents : copy.totalCents;
        return { copy: { ...copy, totalCents }, change: totalCents - copy.totalCents };
    });
    return { left, gone: copies.filter(copy => of(copy) === "gone").length, changed: copies.filter(copy => of(copy) === "changed").length,
        read: left.every(({ copy }) => of(copy) === "here"), best: left.length > 0 && left[0]!.change <= 0 && left.slice(1).every(({ change }) => change >= 0) };
}

const are = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
/** What the box above the deals says about them. `at` is when they were found, "11:13 AM". */
export function dealsText({ left, gone, changed, read }: DealsNow, found: string, at: string): { title: string; text: string } {
    const all = left.length + gone + changed, moved = left.filter(({ change }) => change).length;
    const lost = [gone && are(gone, "is", "are") + " gone", changed && are(changed, "listing has", "listings have") + " changed"].filter(Boolean).join(" and ");
    if (!left.length) return { title: all === 1 ? "That deal is gone" : `All ${all} deals are gone`, text: changed ? `Since ${at}, ${lost}.` : `eBay no longer offers ${all === 1 ? "it" : "them"}.` };
    if (lost) return { title: `${left.length} of ${all} deals ${left.length === 1 ? "is" : "are"} left`, text: `Since ${at}, ${lost}, so ${gone + changed === 1 ? "it's" : "they're"} not shown.` };
    if (!read) return { title: found, text: `eBay couldn't be checked just now. Prices are from ${at}.` };
    if (moved) return { title: found, text: all === 1 ? "It's still for sale at a new price." : `All ${all} are still for sale. ${are(moved, "has", "have")} a new price.` };
    return { title: found, text: all === 1 ? "It's still for sale at the same price." : `All ${all} are still for sale at the same price.` };
}
export const changeText = (cents: number) => cents ? `Price went ${cents > 0 ? "up" : "down"} ${price(Math.abs(cents))}` : null;

/** "near mint copies", "PSA 10 copies". */
export function copiesText({ grader, grade, condition = "any" }: Pick<CardSearchRequest, "grader" | "grade" | "condition">): string {
    if (grader && grader !== "raw") return `${grader}${grade ? ` ${grade}` : ""} copies`;
    return condition === "any" ? "copies" : condition === "exclude-damaged" ? "undamaged copies" : `${conditionNames[condition].toLowerCase()} copies`;
}
const cents = (dollars: number) => Math.round(dollars * 100);
/** The price limits a new search uses again. */
export function rangeText({ minPrice, maxPrice }: Pick<CardSearchRequest, "minPrice" | "maxPrice">): string | null {
    return minPrice != null && maxPrice != null ? `from ${price(cents(minPrice))} to ${price(cents(maxPrice))}` : minPrice != null ? `from ${price(cents(minPrice))}` : maxPrice != null ? `up to ${price(cents(maxPrice))}` : null;
}

const RAW = { any: "any", NM: "near-mint", LP: "lightly-played", MP: "moderately-played", HP: "heavily-played", DMG: "damaged" } as const;
/** A search for the very card and condition a price was checked for. Find has no SGC slabs, so for one it looks for cards out of a slab. */
export function startFrom({ printing: { name, set, number, finish, edition }, target }: Pick<Saved, "printing" | "target">): SearchStart {
    return { criteria: { name, set, number, finish, ...(edition && { edition }), minPrice: null, maxPrice: null,
        ...(target.kind === "raw" ? { grader: "raw", condition: RAW[target.condition] } : target.grader === "SGC" ? { grader: "raw", condition: "any" } : { grader: target.grader, grade: target.grade }) } };
}
/** The condition or grade a search was for, as a price check knows it. Undefined leaves the choice to that page. */
export function targetFrom({ grader, grade, condition }: CardSearchRequest): Saved["target"] | undefined {
    if (grader && grader !== "raw") return grade ? { kind: "graded", grader, grade, qualifier: null } : undefined;
    const code = (Object.keys(RAW) as (keyof typeof RAW)[]).find(code => RAW[code] === condition);
    return code && { kind: "raw", condition: code };
}

/** Which of a line's lookups is which. Auction searches and the rest have neither. */
export function lookups(entry: HistoryEntry): { find?: HistoryEntry; value?: HistoryEntry } {
    const both = [entry, ...entry.also ? [entry.also] : []], find = both.find(({ result }) => result.kind === "find"), value = both.find(({ result }) => result.kind === "value");
    return { ...(find && { find }), ...(value && { value }) };
}
export const dealCount = (n: number) => count(n, "deal");
