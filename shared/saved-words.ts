import { conditionNames, labelGrades, SLAB_TEXT, type RawConditionFilter } from "./card-search.ts";
import type { HistoryEntry } from "./history.ts";
import { PHOTO_GRADES_SHOWN } from "./photo-grades.ts";
import type { SearchWord } from "./search-words.ts";
import { isExpansionName, isSetName, setKey } from "./sets.ts";
import type { Suggestion } from "./suggestions.ts";

// The words of a search through a person's own saved cards: Recent cards and My grades. Only sets, conditions and grades
// found among those cards light up, and the lists filter with the same reading, so a lit word is always one the search uses.

/** One saved search or grade, as its search box knows it. */
export interface SavedCard {
    name: string;
    /** The owner's own name for it. */
    title?: string;
    set: string;
    /** Number, edition and finish, which can be typed too. */
    more: string;
    /** "PSA 9", "Near mint". */
    states: string[];
    image: string | null;
}

/** Lowercase letters and numbers without accents, the rest spaces. As long as the text, so a match's place holds in both. */
const fold = (text: string) => text.replace(/[^]/g, letter => /^[a-z0-9]/.exec(letter.normalize("NFD").toLowerCase())?.[0] ?? " ");
const squeeze = (text: string) => fold(text).replace(/ +/g, " ").trim();

const ALIASES: Record<string, RawConditionFilter> = { nm: "near-mint", lp: "lightly-played", mp: "moderately-played", hp: "heavily-played", dmg: "damaged", "not damaged": "exclude-damaged" };
const CONDITIONS = new Map<string, string>([...Object.entries(conditionNames).filter(([value]) => value !== "any").map(([, name]) => [squeeze(name), name] as const),
    ...Object.entries(ALIASES).map(([words, value]) => [words, conditionNames[value]] as const)]);
const anyOf = (phrases: Iterable<string>) => `\\b(?:${[...phrases].sort((a, b) => b.length - a.length).map(phrase => phrase.replaceAll(" ", " +")).join("|")})\\b`;
const CONDITION = new RegExp(anyOf(CONDITIONS.keys()), "g"), SLAB = new RegExp(SLAB_TEXT, "gi");

/** A condition or grade as its choice is named, or null for other words. */
export function stateName(text: string): string | null {
    const slab = SLAB_TEXT.exec(text);
    if (!slab) return CONDITIONS.get(squeeze(text)) ?? null;
    const grader = slab[1]!.toLowerCase() === "beckett" ? "BGS" : slab[1]!.toUpperCase();
    return labelGrades(grader).includes(slab[2]!) ? `${grader} ${slab[2]}` : null;
}

const isVersion = (part: string) => /^(?:1st Edition|Shadowless|Unlimited|(?:Reverse |Non-)?holo|Any condition)$/i.test(part);
/** A line of Recent cards. Its detail is written "set · number · edition · finish · condition", with what isn't known left out. */
export function savedEntry({ name, detail, imageUrl, result }: HistoryEntry): SavedCard {
    const parts = detail.split(" · ").filter(Boolean), rest = parts.filter(part => !stateName(part)), states = parts.flatMap(part => stateName(part) ?? []);
    // A search of a whole set is named after it.
    const set = !rest.length ? isSetName(name) ? name : "" : isVersion(rest[0]!) || !isSetName(rest[0]!) && (rest[0]!.includes("/") || /^\d+$/.test(rest[0]!)) ? "" : rest[0]!;
    if (result.kind === "grade" && !PHOTO_GRADES_SHOWN) states.push(...[stateName(result.condition ?? "")].filter(state => state !== null));
    else if (result.kind === "grade") for (const [grader, grade] of [["PSA", result.psa], ["CGC", result.cgc]] as const) if (grade !== null) states.push(`${grader} ${grade}`);
    return { name, set, more: rest.slice(rest.length && set ? 1 : 0).join(" "), states, image: imageUrl };
}

export interface SavedReading { words: SearchWord[]; /** The lit set's key. */ set: string; states: string[]; /** The other words. */ rest: string[] }
type SavedKind = "printing" | "condition";

/** Reads a search of these cards. */
export function readSaved(text: string, cards: readonly SavedCard[]): SavedReading {
    const flat = fold(text), words: SearchWord[] = [], states: string[] = [];
    const add = (kind: SavedKind, start: number, end: number) => words.push({ kind, start, end, fields: {} });
    const free = (start: number, end: number) => !words.some(word => start < word.end && end > word.start);
    const known = new Set(cards.flatMap(card => card.states));
    const light = (state: string | null | undefined, { index, 0: found }: RegExpMatchArray) => { if (state && known.has(state) && free(index!, index! + found.length)) { add("condition", index!, index! + found.length); states.push(state); } };
    for (const match of text.matchAll(SLAB)) light(stateName(match[0]), match);
    for (const match of flat.matchAll(CONDITION)) light(CONDITIONS.get(squeeze(match[0])), match);
    let set = "";
    const spellings = new Map(cards.flatMap(card => card.set ? [[squeeze(card.set), setKey(card.set)] as const] : []));
    // A card can share its set's name, and then the word means either.
    for (const card of cards) for (const name of [card.name, card.title]) if (name && setKey(card.set) !== setKey(name)) spellings.delete(squeeze(name));
    if (spellings.size) for (const { index, 0: found } of flat.matchAll(new RegExp(anyOf(spellings.keys()), "g"))) {
        // "Base Set 2" isn't Base Set, saved or not.
        const longer = /^\S* +\S+/.exec(text.slice(index + found.length))?.[0];
        if (!free(index, index + found.length) || longer && isExpansionName(text.slice(index, index + found.length) + longer)) continue;
        add("printing", index, index + found.length); set = spellings.get(squeeze(found))!;
        break;
    }
    words.sort((a, b) => a.start - b.start);
    let rest = "", at = 0;
    for (const word of words) { rest += text.slice(at, word.start) + " "; at = word.end; }
    return { words, set, states, rest: (rest + text.slice(at)).split(/\s+/).map(word => squeeze(word)).filter(Boolean) };
}

/** Whether a card is one the search asks for: its lit set and conditions exactly, and every other word somewhere in its line. */
export function fitsSaved(card: SavedCard, { set, states, rest }: Omit<SavedReading, "words">): boolean {
    if (set && setKey(card.set) !== set || !states.every(state => card.states.includes(state))) return false;
    const line = squeeze([card.title, card.name, card.set, card.more, ...card.states].filter(Boolean).join(" "));
    return rest.every(word => line.includes(word));
}

/** Puts a choice in the text in place of the words of its kind, or at the end. Empty takes them out. */
export function writeSaved(text: string, words: readonly SearchWord[], kind: SavedKind, value: string): string {
    const old = words.filter(word => word.kind === kind);
    let next = text;
    for (const word of old.slice().reverse()) next = next.slice(0, word.start) + (word === old[0] ? value : "") + next.slice(word.end);
    return (old.length ? next : `${next} ${value}`).replace(/ {2,}/g, " ").trim();
}

export interface SavedChoice { value: string; count: number; images: string[] }
const count = (choices: Map<string, SavedChoice>, key: string, value: string, image: string | null) => {
    const choice = choices.get(key) ?? { value, count: 0, images: [] };
    choice.count++;
    // The plainest of a set's spellings names it.
    if (value.length < choice.value.length) choice.value = value;
    if (image && choice.images.length < 3 && !choice.images.includes(image)) choice.images.push(image);
    choices.set(key, choice);
};
/** The sets and conditions the search could still be narrowed to, each with cards behind it. The ones most saved come first. */
export function savedChoices(cards: readonly SavedCard[], reading: SavedReading): { sets: SavedChoice[]; states: SavedChoice[] } {
    const sets = new Map<string, SavedChoice>(), states = new Map<string, SavedChoice>();
    for (const card of cards) {
        if (card.set && fitsSaved(card, { ...reading, set: "" })) count(sets, setKey(card.set), card.set, card.image);
        if (fitsSaved(card, { ...reading, states: [] })) for (const state of card.states) count(states, state, state, card.image);
    }
    return { sets: [...sets.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value)), states: [...states.values()] };
}

/** What finishes the words being typed: a card, or for its last words a set, condition or grade it was saved with. `noun` counts them. */
export function suggestSaved(cards: readonly SavedCard[], text: string, noun: (count: number) => string): { typed: string; items: Suggestion[] } {
    const starts = [...text.matchAll(/\S+/g)].map(match => match.index);
    for (const start of starts.slice(0, 1).concat(starts.slice(1).slice(-3))) {
        const head = text.slice(0, start), typed = text.slice(start).trim(), wanted = squeeze(typed);
        if (!wanted || start && wanted.length < 2) continue;
        const found = new Map<string, SavedChoice & { kind: Suggestion["kind"]; first: boolean }>(), before = readSaved(head, cards);
        for (const card of cards) if (!start || fitsSaved(card, before)) {
            const names: [Suggestion["kind"], string | undefined, string?][] = [["set", card.set, setKey(card.set)], ...card.states.map(state => ["condition", state] as ["condition", string])];
            if (!start) names.unshift(["card", card.title], ["card", card.name]);
            for (const [kind, value, same] of names) {
                const name = squeeze(value ?? ""), at = ` ${name}`.indexOf(` ${wanted}`);
                if (!value || at < 0 || name === wanted) continue;
                const key = `${kind} ${same ?? name}`;
                count(found as Map<string, SavedChoice>, key, value, card.image);
                Object.assign(found.get(key)!, { kind, first: at === 0 });
            }
        }
        // A whole word that already says what is searched needs no finishing.
        const items = [...found.values()].sort((a, b) => Number(b.first) - Number(a.first) || b.count - a.count).slice(0, 5)
            .map(({ kind, value, count, images }) => ({ kind, name: value, value: head + value, images, detail: `${kind === "set" ? "Set · " : ""}${noun(count)}` }));
        if (items.length) return { typed, items };
    }
    return { typed: text.trim(), items: [] };
}
