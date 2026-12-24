import type { CardPrinting } from "../../shared/card-sets.ts";
import { compareCardNumbers } from "../../shared/card-number.ts";
import { observedSetName, setKey } from "../../shared/sets.ts";
import { plainText } from "../../shared/text.ts";

/** One choice of set: a card of that name in that set, with the picture that shows it. */
export interface SetPick { key: string; name: string; set: string; year: number; exact: boolean; cards: CardPrinting[]; image?: string }
export interface Era { label: string; from: number; to: number }
const ERAS: Era[] = ([[1999, 2003], [2004, 2012], [2013, 2019], [2020, 2023]] as const).map(([from, to]) => ({ label: `${from} to ${to}`, from, to }));
ERAS.push({ label: "2024 to now", from: 2024, to: Infinity });

/** The cards grouped by set. Another card with the name in it, like Charizard ex, is its own choice. */
export function setPicks(cards: readonly CardPrinting[]): SetPick[] {
    const picks = new Map<string, SetPick>();
    for (const card of cards) {
        const key = JSON.stringify([card.set, card.name]), pick = picks.get(key);
        if (pick) { pick.cards.push(card); pick.image ??= card.image; }
        else picks.set(key, { key, name: card.name, set: card.set, year: card.year, exact: card.exact, cards: [card], image: card.image });
    }
    return [...picks.values()];
}
/** What the picker shows: a set with the very card asked for is one picture, without the EX, V or trainer cards beside it.
 * They are still found by number. */
export const shownPicks = (picks: readonly SetPick[]) => {
    const exact = new Set(picks.filter(pick => pick.exact).map(pick => pick.set));
    return picks.filter(pick => pick.exact || !exact.has(pick.set));
};
export const setCount = (picks: readonly SetPick[]) => new Set(picks.map(pick => pick.set)).size;
export const erasOf = (picks: readonly SetPick[]) => ERAS.filter(era => picks.some(pick => inEra(pick, era)));
export const inEra = ({ year }: SetPick, { from, to }: Era) => year >= from && year <= to;

/** One wrong, missing, extra or swapped letter in the start of a word. */
function nearStart(typed: string, word: string): boolean {
    if (word.startsWith(typed)) return true;
    if (typed.length < 4) return false;
    let at = 0;
    while (at < typed.length && typed[at] === word[at]) at++;
    const rest = typed.slice(at + 1);
    return word.startsWith(rest, at + 1) || word.startsWith(rest, at) || word.startsWith(typed.slice(at), at + 1)
        || typed[at] === word[at + 1] && typed[at + 1] === word[at] && word.startsWith(typed.slice(at + 2), at + 2);
}
export const looksLikeNumber = (text: string) => /^\s*#?[a-z]{0,4}\d+[a-z]?\s*(?:\/\s*[a-z]{0,3}\d*)?\s*$/i.test(text);

/** The choices that fit what was typed: part of a set's name, its year, its code, or a card number. The closest come first. */
export function matchingPicks(picks: readonly SetPick[], typed: string): { pick: SetPick; card?: CardPrinting }[] {
    const words = plainText(typed).split(" ").filter(Boolean), code = observedSetName(typed.trim().toUpperCase());
    if (!words.length) return [];
    const number = looksLikeNumber(typed) ? typed.replace(/\s|\/\s*$/g, "") : "";
    const main = new Set(shownPicks(picks));
    return picks.flatMap(pick => {
        const own = plainText(pick.set), names = [...own.split(" "), String(pick.year)];
        const card = number ? pick.cards.find(item => compareCardNumbers(item.number, number) === true || /\/\d/.test(number) && item.number.toUpperCase().startsWith(number.toUpperCase().replace(/^#/, ""))) : undefined;
        if (!card && !main.has(pick)) return [];
        const score = own.startsWith(words.join(" ")) ? 0 : setKey(code) === setKey(pick.set) ? 0 : card ? 1 : words.every(word => names.some(name => name.startsWith(word))) ? 2
            : words.every(word => names.some(name => nearStart(word, name))) ? 3 : -1;
        return score < 0 ? [] : [{ pick, card, score }];
    }).sort((a, b) => a.score - b.score || Number(b.pick.exact) - Number(a.pick.exact)).map(({ pick, card }) => ({ pick, ...(card && { card }) }));
}

/** The set a search already points to: the name with its number, or with its year, fits only one. */
export function onlySet(picks: readonly SetPick[], { year, number }: { year?: number; number?: string }): string {
    if (!year && !number) return "";
    const fits = picks.filter(pick => (!year || pick.year === year) && (!number || pick.cards.some(card => compareCardNumbers(card.number, number) === true)));
    return setCount(fits) === 1 && (number || fits.some(pick => pick.exact)) ? fits[0]!.set : "";
}

/** Up to three pictures for what the search covers: spread over the years while any set goes, one card once the set is known. */
export function coverImages(picks: readonly SetPick[], set: string, number: string): string[] {
    if (set || number) {
        const held = picks.filter(pick => !set || setKey(pick.set) === setKey(set)).sort((a, b) => Number(b.exact) - Number(a.exact));
        const cards = held.flatMap(pick => pick.cards).filter(card => !number || compareCardNumbers(card.number, number) === true);
        const image = cards.find(card => card.image)?.image;
        return image ? [image] : [];
    }
    const named = picks.filter(pick => pick.image && pick.exact), shown = named.length ? named : picks.filter(pick => pick.image);
    return [...new Set([shown[0], shown[Math.floor(shown.length / 2)], shown.at(-1)].flatMap(pick => pick ? [pick.image!] : []))];
}
