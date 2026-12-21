// Pure readers for sold-listing titles, used by the condition premium check.
import type { ShortBand } from "./labels.ts";

/**
 * The condition a seller names in a raw sale's title, or null when none is stated or the title
 * names two. "90 HP" and "HP 90" are hit points, never heavily played; "ex" is usually a card
 * name, so it never counts as Excellent; "mint" alone is ignored because sellers use it loosely.
 */
export function saleTitleBand(title: string): ShortBand | null {
    const text = ` ${title.toLowerCase().replace(/\b\d{2,3}\s*hp\b|\bhp\s*\d{2,3}\b/g, " ")} `;
    const found = new Set<ShortBand>();
    if (/\b(dmg|damaged|creased?|poor)\b/.test(text)) found.add("DMG");
    if (/\bhp\b|\bheav(?:y|ily)\s+play(?:ed)?\b/.test(text)) found.add("HP");
    if (/\bmp\b|\bmoderate(?:ly)?\s+play(?:ed)?\b/.test(text)) found.add("MP");
    if (/\blp\b|\blight(?:ly)?\s+play(?:ed)?\b/.test(text)) found.add("LP");
    if (/\bnm\b|\bnear\s+mint\b/.test(text)) found.add("NM");
    return found.size === 1 ? [...found][0]! : null;
}

const OTHER_COPY = /\b(1st|first)\s*ed|\bshadowless\b|\bjapan|\bjpn?\b|\bkorean\b|\bgerman\b|\bfrench\b|\bitalian\b|\bspanish\b|\bdutch\b|\bportuguese\b|\b(psa|cgc|bgs|sgc|beckett)\b|\bgraded\b|\bslab|\bproxy\b|\bcustom\b|\blot\b|\bbundle\b|\bset of\b|\bplayset\b|\bx\s?[2-9]\b|\b[2-9]\s?x\b|\bchoose\b|\bpick your\b|\bnon[\s-]?holo|\breverse\b|\berror\b|\bmiscut\b|\bpre[\s-]?release\b|\bstaff\b|\bcelebrations\b|\bbase set 2\b/i;

/** True when a title names a different print, language, slab or a multi-card lot, whose price says nothing about condition. */
export const isOtherCopy = (title: string): boolean => OTHER_COPY.test(title);

export const median = (values: readonly number[]): number | null => {
    if (!values.length) return null;
    const sorted = [...values].sort((a, b) => a - b), mid = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[mid]! : (sorted[mid - 1]! + sorted[mid]!) / 2;
};

/** Repeatable 90% bootstrap interval for a median, so a thin sample shows as a wide range. */
export function medianInterval(values: readonly number[], rounds = 2000): [number, number] | null {
    if (values.length < 3) return null;
    let state = 20261221;
    const random = () => { state = (state * 1664525 + 1013904223) >>> 0; return state / 2 ** 32; };
    const medians = Array.from({ length: rounds }, () => median(values.map(() => values[Math.floor(random() * values.length)]!))!).sort((a, b) => a - b);
    return [medians[Math.floor(rounds * 0.05)]!, medians[Math.floor(rounds * 0.95)]!];
}
