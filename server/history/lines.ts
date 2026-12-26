import { normalizeCardNumber } from "../../shared/card-number.ts";
import { listingsShown, type HistoryEntry } from "../../shared/history.ts";
import { savedEntry } from "../../shared/saved-words.ts";
import { setKey } from "../../shared/sets.ts";

// The list's lines. Finding a card and checking its value are two looks at one card, so both are one line, in each
// condition or grade asked for. Grades, flips and auction searches keep lines of their own.

const plain = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();
/** What both kinds leave unsaid as often as they say it. First edition, shadowless, reverse holo and non-holo are other cards. */
const UNSAID = /^(?:unlimited|holo|any condition)$/i;

/** Two lookups with the same key are the same card in the same condition. */
export function lineKey(entry: HistoryEntry): string {
    if (entry.result.kind !== "find" && entry.result.kind !== "value") return entry.id;
    // The detail is written "set · number · edition · finish · condition", with what isn't known left out.
    const { set } = savedEntry(entry), [, number = "", ...rest] = entry.detail.split(" · "), read = /\s/.test(number) ? null : normalizeCardNumber(number);
    // Without a set and number the words could mean several cards, so only the very same search joins.
    if (!set || read?.number == null) return JSON.stringify([entry.kind, plain(entry.name), plain(entry.detail)]);
    // "4" and "4/102" are one card once the set is known.
    return JSON.stringify([plain(entry.name), setKey(set), read.numberPrefix, read.number, rest.filter(part => !UNSAID.test(part)).map(plain)]);
}

/** Joins entries, given newest first, into lines, newest first. `apart` keeps some from joining the others: archived ones have lines of their own. */
export function lines(entries: readonly HistoryEntry[], apart: (entry: HistoryEntry) => unknown = () => ""): HistoryEntry[] {
    const found = new Map<string, { lead: HistoryEntry; also?: HistoryEntry; ids: string[] }>();
    for (const entry of entries) {
        const key = JSON.stringify([apart(entry), lineKey(entry)]), line = found.get(key);
        if (!line) { found.set(key, { lead: entry, ids: [entry.id] }); continue; }
        line.ids.push(entry.id);
        if (!line.also && entry.kind !== line.lead.kind) line.also = entry;
    }
    return [...found.values()].map(({ lead, also, ids }) => ({ ...lead, ...(also && { also }), ...(ids.length > 1 && { ids }) }));
}

/** The entry without the price of a listing that may no longer be shown. */
export function current<T extends Pick<HistoryEntry, "at" | "result">>(entry: T, now = Date.now()): T {
    return entry.result.kind === "find" && entry.result.bestCents !== null && !listingsShown(entry.at, now) ? { ...entry, result: { ...entry.result, bestCents: null } } : entry;
}
