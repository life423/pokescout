import { randomUUID } from "node:crypto";
import { compareCardNumbers } from "../../../shared/card-number.ts";
import { suggestCards } from "../../../shared/card-text.ts";
import type { CardPrinting } from "../../../shared/card-sets.ts";
import { setKey, setSearchNames } from "../../../shared/sets.ts";
import type { SetCardsAnswer, SuggestAnswer, Suggestion } from "../../../shared/suggestions.ts";
import { plainText } from "../../../shared/text.ts";
import popular from "../../../client/src/popular-cards.json" with { type: "json" };
import { namedSets, valuableCards } from "../../flips/catalog.ts";
import { canonicalCatalogName } from "../../identity/catalog-name.ts";
import { withProviderContext } from "../../lib/provider-context.ts";
import { pkmnPricesGet } from "../../pricing/pkmnprices.ts";
import { allSets, cardSets, pictured, setDefaults, type Dependencies, type SetInfo } from "./card-sets.ts";
import { SearchInputError } from "../card-search.ts";
import { BASE, cardNumber, catalogImage, list, page } from "./catalog.ts";

// Help for a search box while its words are typed: sets and cards that finish them, and the cards of one set.
// The names and pictures come from the free catalog and are kept a week.

const HOURS = 24 * 7, SETS = 3, NAMES = 3, CARDS = 6, LONGEST = 80, MOST_CARDS = 500;
/** Pictures that take longer than this are left for the next time; the names are worth more than the wait. */
const PICTURE_WAIT = 1200;
/** With nothing else to show, the catalog's card names may take this many times longer. */
const NAMES_ONLY = 3;
/** The cards are held back for their order, so it can't keep them long. */
const PRICE_WAIT = 4000;

const text = (value: unknown) => {
    const typed = typeof value === "string" ? value.trim().replace(/\s+/g, " ") : "";
    if (typed.length > LONGEST) throw new SearchInputError("Type a shorter name.");
    return typed;
};

/** One set's cards: the ones numbered past the set's size first, since those are its rarest, then by number. */
export function createSetContents({ fetch, read, write }: Pick<Dependencies, "fetch" | "read" | "write"> = setDefaults) {
    return async (set: SetInfo, signal: AbortSignal): Promise<CardPrinting[]> => {
        const key = `tcgdex:set-cards:v1:${set.id}`, saved = await read(key, HOURS);
        if (Array.isArray(saved)) return saved.map(pictured);
        const size = set.cardCount?.official ?? Infinity, rare = (local: string) => /^\d+$/.test(local) && Number(local) > size;
        const found = list((await fetch(`${BASE}sets/${encodeURIComponent(set.id)}`, signal) as { cards?: unknown }).cards)
            .filter(card => typeof card.id === "string" && typeof card.name === "string" && card.localId != null)
            .map(card => ({ ...card, localId: String(card.localId) }) as { id: string; name: string; localId: string; image?: unknown })
            .sort((a, b) => Number(rare(b.localId)) - Number(rare(a.localId)) || a.localId.localeCompare(b.localId, "en", { numeric: true }));
        const cards = found.map((card): CardPrinting => {
            const image = catalogImage(card.image, false);
            return { id: card.id, name: card.name, set: set.name, year: set.year, number: cardNumber(card, set), ...(image && { image }), exact: true };
        });
        if (cards.length) await write(key, cards);
        return cards.map(pictured);
    };
}

interface NamedCard { name: string; sets: number; image?: string }
/** "Rocket's", "Rocket’s" and "rockets" are one word. */
const nameKey = (name: string) => plainText(name.replace(/['‘’]/g, ""));
/** Card names that hold the typed words, such as "Dark Charizard" or "Professor Oak". The ones that start with them come first, then the most printed. */
export function createCardNames({ fetch, read, write }: Pick<Dependencies, "fetch" | "read" | "write"> = setDefaults, sets: () => Promise<Map<string, SetInfo>> = allSets) {
    const asking = new Map<string, Promise<NamedCard[]>>();
    async function holding(word: string): Promise<NamedCard[]> {
        const key = `tcgdex:card-names:v1:${word}`, saved = await read(key, HOURS);
        if (Array.isArray(saved)) return saved as NamedCard[];
        const [known, cards] = await Promise.all([sets(), fetch(page("cards", { name: word }, MOST_CARDS), AbortSignal.timeout(8_000)).then(list)]);
        const names = new Map<string, { name: string; sets: Set<string>; image?: string }>();
        for (const { id, localId, name, image } of cards) {
            const set = String(id).slice(0, -String(localId).length - 1);
            // A name with brackets is the catalog's own wording. The phone game's sets start with a capital letter; other sets without a year, such as Ancient Mew's, are real.
            if (typeof name !== "string" || name.includes("(") || !known.has(set) && !/^[a-z]/.test(set)) continue;
            const found = names.get(nameKey(name)) ?? { name: name.replace(/[‘’]/g, "'"), sets: new Set<string>() };
            found.image ??= pictured({ id: String(id), image: catalogImage(image, false) } as CardPrinting).image;
            names.set(nameKey(name), { ...found, sets: found.sets.add(set) });
        }
        const answer = [...names.values()].map(({ name, sets, image }): NamedCard => ({ name, sets: sets.size, ...(image && { image }) }));
        if (answer.length) await write(key, answer);
        return answer;
    }
    return async (typed: string): Promise<NamedCard[]> => {
        const wanted = nameKey(typed), words = wanted.split(" "), whole = words.slice(0, -1).filter(word => word.length > 3 && !word.startsWith("poke"));
        // A finished word is asked for, so the letters typed after it need no new lookup. The catalog minds apostrophes and accents: Farfetch'd, Poké Ball.
        const word = (whole.length ? whole : words).toSorted((a, b) => Number(a.startsWith("poke")) - Number(b.startsWith("poke")) || b.length - a.length)[0]!.replace(/(?<=.{4})[sd]$/, "");
        if (word.length < 3) return [];
        let answer = asking.get(word);
        if (!answer) asking.set(word, answer = holding(word).finally(() => { asking.delete(word); }));
        const at = ({ name }: NamedCard) => ` ${nameKey(name)}`.indexOf(` ${wanted}`);
        return (await answer).filter(card => at(card) >= 0).sort((a, b) => Number(at(a) > 0) - Number(at(b) > 0) || b.sets - a.sets || a.name.length - b.name.length);
    };
}

const POPULAR = popular.cards.map(({ name, number, set }) => ({ name, number, set }));
const often = (name: string) => popular.cards.filter(card => card.name.split(" ").includes(name)).length;
/** Pokémon names first, the ones collectors look for most ahead, then well-known cards. */
function cardWords(typed: string) {
    const all = suggestCards(typed, [], 40), names = all.filter(item => !item.detail).sort((a, b) => often(b.label) - often(a.label)).slice(0, NAMES);
    const named = [...all.filter(item => item.detail), ...suggestCards(typed, POPULAR, 40).filter(item => item.detail)];
    return [...names, ...named.filter((item, index) => named.findIndex(other => other.value === item.value) === index)].slice(0, CARDS);
}
const POPULAR_IDS = new Map(popular.cards.map(card => [`${card.name} ${card.number} ${card.set}`, card.id]));

export function createSuggestions({ sets = allSets, contents = createSetContents(), printings = cardSets, cardNames = createCardNames(), wait = PICTURE_WAIT } = {}) {
    return async (input: { q?: unknown }, signal: AbortSignal = AbortSignal.timeout(8_000)): Promise<SuggestAnswer> => {
        const typed = text(input.q), words = plainText(typed);
        if (words.length < 2) return { suggestions: [] };
        return withProviderContext({ searchId: randomUUID() }, async () => {
            let partial = false as boolean;
            // The names must come even when the catalog is down.
            const known = await sets().catch(() => { partial = true; return new Map<string, SetInfo>(); });
            const fits = [...known.values()].flatMap(set => {
                const name = plainText(set.name), at = ` ${name}`.indexOf(` ${words}`);
                return at < 0 ? [] : [{ set, at }];
            }).sort((a, b) => Number(a.at > 0) - Number(b.at > 0) || a.set.name.length - b.set.name.length || b.set.year - a.set.year).slice(0, SETS);
            const listed = cardWords(typed), until = (time: number) => AbortSignal.any([signal, AbortSignal.timeout(time)]), late = until(wait);
            /** The lookup goes on after the wait, so its answer is saved for the next letter. */
            const inTime = <T>(work: Promise<T>, none: T, late: AbortSignal): Promise<T> => Promise.race([work.catch(() => { partial = true; return none; }),
                new Promise<T>(resolve => { const stop = () => { partial = true; resolve(none); }; if (late.aborted) stop(); else late.addEventListener("abort", stop, { once: true }); })]);
            const setRows = fits.map(async ({ set }): Promise<Suggestion> => {
                const cards = await inTime(contents(set, AbortSignal.timeout(8_000)), [], late), count = set.cardCount?.total;
                return { kind: "set", name: set.name, value: set.name, detail: ["Set", set.year, count && `${count} cards`].filter(Boolean).join(" · "), images: cards.flatMap(card => card.image ? [card.image] : []).slice(0, 3) };
            });
            const cardRows = listed.map(async ({ label, detail, value }): Promise<Suggestion> => {
                const id = POPULAR_IDS.get(value), row = { kind: "card" as const, name: label, value, detail: detail ?? "", images: id ? [`/favorites/${id}.png`] : [] };
                if (detail) return row;
                const cards = (await inTime(printings({ name: value }, AbortSignal.timeout(8_000)), [], late)).filter(card => card.exact), count = new Set(cards.map(card => card.set)).size;
                return { ...row, detail: count ? `In ${count} set${count === 1 ? "" : "s"}` : "", images: cards.flatMap(card => card.image ? [card.image] : []).slice(0, 1) };
            });
            const more = listed.length < CARDS && words.length > 2 ? inTime(cardNames(typed), [], fits.length || listed.length ? late : until(wait * NAMES_ONLY)) : [];
            const [suggestions, names] = await Promise.all([Promise.all([...setRows, ...cardRows]), more]), shown = new Set(listed.map(item => nameKey(item.label)));
            suggestions.push(...names.filter(({ name }) => !shown.has(nameKey(name))).slice(0, CARDS - listed.length).map(({ name, sets, image }): Suggestion =>
                ({ kind: "card", name, value: name, detail: `In ${sets} set${sets === 1 ? "" : "s"}`, images: image ? [image] : [] })));
            return { suggestions, ...(partial && { partial: true }) };
        });
    };
}
export const suggestWords = createSuggestions();

export function createSetCards({ sets = allSets, contents = createSetContents(), get = pkmnPricesGet as (path: string, maxAgeHours?: number) => Promise<unknown>, wait = PRICE_WAIT } = {}) {
    /** `priced` puts the cards a flip search would check first. It is asked only when the cards are opened, never while typing. */
    return async (input: { set?: unknown; priced?: unknown }, signal: AbortSignal = AbortSignal.timeout(12_000)): Promise<SetCardsAnswer> => {
        const wanted = text(input.set);
        if (!wanted) return { cards: [] };
        return withProviderContext({ searchId: randomUUID() }, async () => {
            const keys = setSearchNames(wanted).map(setKey), known = [...(await sets()).values()];
            const set = known.find(item => setKey(item.name) === keys[0]) ?? known.find(item => keys.includes(setKey(item.name)));
            const cards = set ? await contents(set, signal) : [];
            if (!input.priced || !cards.length) return { cards };
            try {
                const slow = AbortSignal.any([signal, AbortSignal.timeout(wait)]);
                const top = await Promise.race([namedSets(wanted, get).then(({ sets }) => valuableCards(sets, get)), new Promise<never>((_, reject) => slow.addEventListener("abort", () => reject(slow.reason), { once: true }))]), left = new Set(cards), first: CardPrinting[] = [];
                for (const { name, number } of top) {
                    const same = [...left].find(card => compareCardNumbers(card.number, String(number ?? "")) === true && canonicalCatalogName(String(name)).includes(canonicalCatalogName(card.name)));
                    if (same) { left.delete(same); first.push(same); }
                }
                return { cards: [...first, ...left] };
            } catch { return { cards, partial: true }; }
        });
    };
}
export const setCards = createSetCards();
