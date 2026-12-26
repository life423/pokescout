import { normalizeCardNumber } from "../../shared/card-number.ts";
import { listingsShown, type HistoryEntry } from "../../shared/history.ts";
import { savedEntry } from "../../shared/saved-words.ts";
import { setKey } from "../../shared/sets.ts";

// The list's lines. Finding a card and checking its value are two looks at one card, so both are one line, in each
// condition or grade asked for. Grades, flips and auction searches never join them.

const plain = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
/** What both kinds leave unsaid as often as they say it. First edition, shadowless, reverse holo and non-holo are other cards. */
const UNSAID = /^(?:unlimited|holo|any condition)$/i;
const VERSION = /^(?:1st edition|shadowless|reverse holo|non-holo)$/i, SLAB = /^(?:psa|cgc|bgs|sgc)\b/i;

/** Which card an entry is about, and the condition or grade asked for, empty when any would do. Lookups that are the same in both are one line. */
export function cardOf(entry: HistoryEntry): { card: string; state: string } {
    // The same auction search run again is one line, showing the newest. The line says how many hours ahead it looked, so another window is another line.
    if (entry.result.kind === "auctions") return { card: JSON.stringify(["auctions", plain(entry.name), plain(entry.detail), entry.result.windowHours]), state: "" };
    if (entry.result.kind !== "find" && entry.result.kind !== "value") return { card: entry.id, state: "" };
    // The detail is written "set · number · edition · finish · condition", with what isn't known left out.
    const { set } = savedEntry(entry), [, number = "", ...rest] = entry.detail.split(" · "), read = /\s/.test(number) ? null : normalizeCardNumber(number);
    // Without a set and number the words could mean several cards, so only the very same search joins.
    if (!set || read?.number == null) return { card: JSON.stringify([entry.kind, plain(entry.name), plain(entry.detail)]), state: "" };
    const said = rest.filter(part => !UNSAID.test(part)), parts = (version: boolean) => said.filter(part => VERSION.test(part) === version).map(plain);
    // "4" and "4/102" are one card once the set is known.
    return { card: JSON.stringify([plain(entry.name), setKey(set), read.numberPrefix, read.number, ...parts(true)]), state: parts(false).join(" ") };
}

/** Joins entries, given newest first, into lines, newest first. `apart` keeps some from joining the others: archived ones have lines of their own.
 * Most searches name no condition while a price check always does, so such a search also joins the newest price of its card out of a slab, unless a search for that very condition already has. */
export function lines(entries: readonly HistoryEntry[], apart: (entry: HistoryEntry) => unknown = () => ""): HistoryEntry[] {
    interface Line { card: string; state: string; entries: HistoryEntry[] }
    const found = new Map<string, Line>();
    for (const entry of entries) {
        const { card, state } = cardOf(entry), place = JSON.stringify([apart(entry), card]), key = JSON.stringify([place, state]), line = found.get(key);
        if (line) line.entries.push(entry); else found.set(key, { card: place, state, entries: [entry] });
    }
    const has = (line: Line, kind: HistoryEntry["kind"]) => line.entries.some(entry => entry.kind === kind), all = [...found.values()], joined = new Set<Line>();
    for (const search of all) {
        if (search.state || !has(search, "find") || has(search, "value")) continue;
        const price = all.find(line => line.card === search.card && line.state && !SLAB.test(line.state) && !has(line, "find"));
        if (!price) continue;
        search.entries = [...search.entries, ...price.entries].sort((a, b) => b.at.localeCompare(a.at));
        joined.add(price);
    }
    return all.filter(line => !joined.has(line)).map(({ entries }) => {
        const lead = entries[0]!, also = entries.find(entry => entry.kind !== lead.kind);
        return { ...lead, ...(also && { also }), ...(entries.length > 1 && { ids: entries.map(entry => entry.id) }) };
    }).sort((a, b) => b.at.localeCompare(a.at));
}

/** The entry without the price of a listing that may no longer be shown. */
export function current<T extends Pick<HistoryEntry, "at" | "result">>(entry: T, now = Date.now()): T {
    return entry.result.kind === "find" && entry.result.bestCents !== null && !listingsShown(entry.at, now) ? { ...entry, result: { ...entry.result, bestCents: null } } : entry;
}
