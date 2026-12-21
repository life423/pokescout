// Pure rules that decide which copies a photo inspector sees. No model grades or pipeline picks.
import { createHash } from "node:crypto";
import type { AnswerKeyCard } from "./config.ts";
import type { SnapshotListing } from "./snapshot.ts";

const fold = (text: string) => text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const EXCLUDE = /\b(1st|first)\s*ed|\bshadowless\b|\bjapanese\b|\bjapan\b|\bkorean\b|\bgerman\b|\bfrench\b|\bitalian\b|\bspanish\b|\bpsa\b|\bcgc\b|\bbgs\b|\bbeckett\b|\bgraded\b|\bproxy\b|\bcustom\b|\bfake\b|\borica\b|\blot\b|\bbundle\b|non[\s-]?holo|\breverse\b|\bjumbo\b|\bslab/;

/** True when a title plausibly names this exact card: its name, its number (or no other number of the set), no excluded words. */
export function titleMatches(title: string, card: Pick<AnswerKeyCard, "name" | "number">): boolean {
    const text = fold(title);
    const name = fold(card.name).replace(/\./g, "\\.?").replace(/\s+/g, "\\s*");
    if (!new RegExp(`\\b${name}\\b`).test(text) || EXCLUDE.test(text) || /[\u3040-\u30ff\u4e00-\u9fff]/.test(title)) return false;
    const [num, total] = card.number.split("/").map(part => Number(part));
    const fractions = [...text.matchAll(/\b0*(\d{1,3})\s*\/\s*0*(\d{2,3})\b/g)].map(match => [Number(match[1]), Number(match[2])]);
    if (fractions.some(([a, b]) => a === num && b === total)) return true;
    // Another collector number (or another set's total) means another card, such as a reprint.
    if (fractions.length) return false;
    return new RegExp(`#\\s*0*${num}\\b`).test(text) || /\bholo\b/.test(text);
}

/** The seller's own condition claim from the item specifics or title, used only to spread the shortlist across conditions. */
export function claimedBand(listing: Pick<SnapshotListing, "title" | "cardCondition">): string {
    const text = ` ${fold(`${listing.cardCondition ?? ""} ${listing.title}`)} `;
    if (/\b(dmg|damaged|poor|crease|creased|tear|tearing|torn)\b/.test(text)) return "DMG";
    if (/\b(heavily played|heavy play)\b|\bhp\b(?!\s*\d)/.test(text)) return "HP";
    if (/\b(moderately played|mp)\b/.test(text)) return "MP";
    if (/\b(lightly played|lp|excellent|ex)\b/.test(text)) return "LP";
    if (/\b(near mint|nm|mint)\b/.test(text)) return "NM";
    return "unstated";
}

/** Prints that share a card's name and number but are not the wanted Unlimited copy. */
const OTHER_PRINT = /\bpre[\s-]?release\b|\bcelebrations\b|\bbase set 2\b|\blegendary collection\b/i;

/**
 * Copies nobody inspected that could still beat the current best: the title names the card, the
 * total is known and at most 5% above the best copy's, and the seller does not call it heavily
 * played or damaged. "Best" is only proven against these once they have been looked at.
 */
export function openChallengers(listings: readonly SnapshotListing[], card: Pick<AnswerKeyCard, "name" | "number">, inspected: ReadonlySet<string>, bestDelivered: number): SnapshotListing[] {
    return listings.filter(row => !inspected.has(row.id) && row.photos.length > 0 && row.delivered !== null && row.delivered <= bestDelivered * 1.05 &&
        titleMatches(row.title, card) && !OTHER_PRINT.test(row.title) && !["HP", "DMG"].includes(claimedBand(row)));
}

/** A repeatable random sample (ordered by a hash of the seed and listing ID), so the beat rate can be projected onto the copies left out. */
export function sampleChallengers<T extends { id: string }>(rows: readonly T[], count: number, seed: string): T[] {
    const key = (row: T) => createHash("sha256").update(`${seed}:${row.id}`).digest("hex");
    return [...rows].sort((a, b) => key(a).localeCompare(key(b))).slice(0, count);
}
