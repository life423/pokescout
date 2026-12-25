import { cardName, readSearchWords, type SearchWord } from "../../../../shared/search-words.ts";
import { isExpansionName } from "../../../../shared/sets.ts";

/** A search read for a box that also takes a set on its own: "Aquapolis PSA 9" is a whole set, "Lugia Aquapolis" one card. */
export function readSmartWords(text: string): { words: SearchWord[]; name: string; /** The set, when no card is named. */ setOnly: string } {
    const words = readSearchWords(text), name = cardName(text), at = text.toLowerCase().indexOf(name.toLowerCase());
    if (!name || at < 0 || !isExpansionName(name) || words.some(word => word.kind === "printing")) return { words, name, setOnly: "" };
    return { name, setOnly: name, words: [...words, { kind: "printing" as const, start: at, end: at + name.length, fields: { set: name } }].sort((a, b) => a.start - b.start) };
}
