import species from "./pokemon-names.json" with { type: "json" };
import { EXPANSIONS, isExpansionName, isSetName } from "./sets.ts";

// Tidies what someone types for a card before it is understood: collector nicknames become the
// card they mean, and a misspelled Pokémon name becomes the real one. Plain code, no AI, shared by
// Find a card and Check value (server) and the search suggestions (client).

export const POKEMON_NAMES: readonly string[] = species.names;

/** Nicknames collectors use for one specific card. Only well-known ones, each naming a single printing. */
export const CARD_NICKNAMES: readonly { nickname: string; card: string }[] = [
    { nickname: "moonbreon", card: "Umbreon VMAX 215/203 Evolving Skies" },
    { nickname: "umbreon alt art", card: "Umbreon VMAX 215/203 Evolving Skies" },
    { nickname: "rayquaza alt art", card: "Rayquaza VMAX 218/203 Evolving Skies" },
    { nickname: "lugia alt art", card: "Lugia V 186/195 Silver Tempest" },
    { nickname: "giratina alt art", card: "Giratina V 186/196 Lost Origin" },
    { nickname: "sylveon alt art", card: "Sylveon VMAX 212/203 Evolving Skies" },
    { nickname: "bubble mew", card: "Mew ex 232/091 Paldean Fates" },
    { nickname: "van gogh pikachu", card: "Pikachu with Grey Felt Hat 085" },
    { nickname: "pikachu van gogh", card: "Pikachu with Grey Felt Hat 085" },
    { nickname: "latias latios alt art", card: "Latias & Latios GX 170/181 Team Up" },
    { nickname: "latias and latios alt art", card: "Latias & Latios GX 170/181 Team Up" },
];
// Short words that stand for longer ones.
const WORDS: readonly [RegExp, string][] = [
    [/\bzard\b/gi, "Charizard"],
    [/\b(?:1st|first)\s*ed\.?(?!i)\b/gi, "1st Edition"],
    [/\bshadowles\b/gi, "Shadowless"],
];
// Words that are never a misspelled Pokémon, though some sit close to one.
const KEEP = new Set(["edition", "unlimited", "shadowless", "holo", "holofoil", "reverse", "promo", "secret", "illustration", "special", "celebrations",
    "evolving", "skies", "fossil", "jungle", "rocket", "gym", "heroes", "challenge", "genesis", "discovery", "revelation", "destiny", "expedition",
    "aquapolis", "skyridge", "legendary", "collection", "classic", "silver", "tempest", "origin", "brilliant", "stars", "astral", "radiance", "paldea",
    "obsidian", "flames", "paradox", "temporal", "forces", "twilight", "masquerade", "shrouded", "fable", "stellar", "crown", "surging", "sparks",
    "prismatic", "evolutions", "journey", "together", "rivals", "black", "white", "bolt", "flare", "mega", "dark", "light", "shining", "radiant",
    "alolan", "galarian", "hisuian", "paldean", "vmax", "vstar", "graded", "ungraded", "mint", "played", "lightly", "moderately", "heavily", "damaged",
    "pokemon", "card", "cards", "english", "japanese", "first", "base", "team", "trainer", "energy", "stadium", "supporter", "full", "art", "alternate", "cosmos",
    // Printed on real cards and sets.
    "magma", "magmas", "helmet", "steel", "electric", "phone", "lantern", "baton", "magnetic", "viridian", "phantoms", "apron", "archer", "boundary", "dragonium",
    "hunter", "kindler", "lanettes", "minion", "mischief", "reboot", "superior", "towel", "turos", "weeding",
    "hidden", "fates", "shiny", "vault", "crystal", "storm", "power", "keepers", "great", "encounters", "majestic", "dawn", "arceus", "triumphant",
    "undaunted", "unleashed", "emerging", "guardians", "rising", "burning", "shadows", "crimson", "invasion", "ultra", "prism", "lost", "thunder",
    "unbroken", "bonds", "unified", "minds", "cosmic", "eclipse", "sword", "shield", "rebel", "clash", "darkness", "ablaze", "vivid", "voltage",
    "battle", "styles", "chilling", "reign", "fusion", "strike", "delta", "spark", "scarlet", "violet", "destined", "phantasmal", "ascended"]);

const letters = (text: string) => text.normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase().replace(/[^a-z]/g, "");
const SPECIES = POKEMON_NAMES.filter(name => !/\s/.test(name)).map(name => ({ name, key: letters(name) })).filter(item => item.key.length >= 4);
const KNOWN = new Set(SPECIES.map(item => item.key));
export const DASHED_CARD_FORM = /[-\u2010-\u2015](?:ex|gx|vmax|vstar|v|break|legend|lv\.?x)\b/i;

const ANY_SPECIES = new Map(POKEMON_NAMES.map(name => [letters(name), name]));
const GOLD_STAR = /\bgold[\s-]*stars?\b|\s*[★☆⭐]/i;

/** Edit distance with swaps of neighbors (Damerau), stopping early past `limit`. */
export function editDistance(a: string, b: string, limit = 3): number {
    if (Math.abs(a.length - b.length) > limit) return limit + 1;
    const rows: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) rows[0]![j] = j;
    for (let i = 1; i <= a.length; i++) {
        let best = Infinity;
        for (let j = 1; j <= b.length; j++) {
            const cost = a[i - 1] === b[j - 1] ? 0 : 1;
            let value = Math.min(rows[i - 1]![j]! + 1, rows[i]![j - 1]! + 1, rows[i - 1]![j - 1]! + cost);
            if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, rows[i - 2]![j - 2]! + 1);
            rows[i]![j] = value;
            best = Math.min(best, value);
        }
        if (best > limit) return limit + 1;
    }
    return rows[a.length]![b.length]!;
}

/** The Pokémon a misspelled word most likely means, when exactly one is close enough. */
export function correctPokemonWord(word: string): string | null {
    const form = DASHED_CARD_FORM.exec(word);
    if (form) {
        const corrected = correctPokemonWord(word.slice(0, form.index));
        return corrected ? corrected + word.slice(form.index) : null;
    }
    const key = letters(word);
    if (key.length < 5 || KNOWN.has(key) || KEEP.has(key) || key !== word.toLowerCase().replace(/[^a-z]/g, "") || /\d/.test(word)) return null;
    const limit = key.length >= 8 ? 2 : 1;
    let best: { name: string; distance: number }[] = [];
    for (const item of SPECIES) {
        const distance = editDistance(key, item.key, limit);
        if (distance > limit) continue;
        if (!best.length || distance < best[0]!.distance) best = [{ name: item.name, distance }];
        else if (distance === best[0]!.distance) best.push({ name: item.name, distance });
    }
    return best.length === 1 ? best[0]!.name : null;
}

// A short or everyday name on its own, such as Dragon, sits too close to other words. Base Set 2 differs from Base Set only by its number.
const SET_KEYS = EXPANSIONS.map(name => ({ name, key: letters(name) })).filter(({ name, key }) => !/\d/.test(name) && (isExpansionName(name) || key.length >= 8 && !KEEP.has(key)));
const isPokemon = (word: string) => ANY_SPECIES.has(letters(word)) || correctPokemonWord(word) !== null;
/** "gengar fosil" means Fossil: a misspelled set beside a Pokémon's name, when no set is named and exactly one is close enough. */
function misspelledSet(text: string): { start: number; end: number; name: string } | null {
    const words = [...text.matchAll(/[^\s,;]+/g)].map(({ 0: word, index }) => ({ word, start: index, end: index + word.length }));
    const spans = [4, 3, 2, 1].flatMap(size => words.slice(0, Math.max(0, words.length - size + 1)).map((_, at) => ({ at, size, start: words[at]!.start, end: words[at + size - 1]!.end })));
    if (spans.some(({ size, start, end }) => (size > 1 ? isSetName : isExpansionName)(text.slice(start, end)))) return null;
    for (const { at, size, start, end } of spans) {
        const typed = text.slice(start, end), key = letters(typed), own = words.slice(at, at + size), after = words.slice(at + size).some(({ word }) => isPokemon(word));
        // A number is never a misspelling, and "Team Rocket's Meowth" is a card.
        if (key.length < 5 || /[\d'’]/.test(typed) || size === 1 && KEEP.has(key) || own.some(({ word }) => isPokemon(word)) || !after && !words.slice(0, at).some(({ word }) => isPokemon(word))) continue;
        const limit = key.length >= 8 ? 2 : 1, near = SET_KEYS.map(set => ({ ...set, distance: editDistance(key, set.key, limit) })).filter(set => set.distance <= limit && !(after && key === set.key + "s")).sort((a, b) => a.distance - b.distance);
        if (near[0]?.distance === 0) return null;
        if (near[0] && near[1]?.distance !== near[0].distance) return { start, end, name: near[0].name };
    }
    return null;
}

export interface TidiedCardText { text: string; notes: string[] }
/** "moonbreon" → "Umbreon VMAX 215/203 Evolving Skies"; "charzard base set" → "Charizard base set". */
export function tidyCardText(input: string): TidiedCardText {
    let text = input.trim().replace(/\s+/g, " ");
    const notes: string[] = [];
    const plain = text.toLowerCase().replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
    // A nickname names the card outright; the rest of what was typed (a grade, a condition) stays.
    for (const { nickname, card } of [...CARD_NICKNAMES].sort((a, b) => b.nickname.length - a.nickname.length)) {
        if (!(` ${plain} `).includes(` ${nickname} `) || /\d+\s*\/\s*\d+/.test(text)) continue;
        const words = nickname.split(" ").map(word => word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
        text = text.replace(new RegExp(`\\b${words.join("[^a-z0-9]+")}\\b`, "i"), card).trim();
        notes.push(`Read “${nickname}” as ${card}.`);
        break;
    }
    for (const [pattern, replacement] of WORDS) text = text.replace(pattern, replacement);
    const set = misspelledSet(text);
    if (set) {
        notes.push(`Read “${text.slice(set.start, set.end)}” as ${set.name}.`);
        text = text.slice(0, set.start) + set.name + text.slice(set.end);
    }
    text = text.replace(/[\p{L}'’.-]+/gu, word => {
        const fixed = correctPokemonWord(word);
        if (!fixed) return word;
        notes.push(`Read “${word}” as ${fixed}.`);
        return fixed;
    });
    // Collectors say "gold star"; the catalogs file the card as "Umbreon Star". Left as typed, the words were dropped and an ordinary card came back.
    const star = GOLD_STAR.exec(text)?.[0].trim(), typed = star && text.match(/[\p{L}'’.-]+/gu)?.find(word => ANY_SPECIES.has(letters(word)));
    if (typed) {
        const pokemon = ANY_SPECIES.get(letters(typed))!;
        text = text.replace(GOLD_STAR, " ").replace(/\s+/g, " ").trim();
        if (!text.toLowerCase().includes(`${typed.toLowerCase()} star`)) text = text.replace(typed, `${pokemon} Star`);
        notes.push(`Read “${star}” as ${pokemon} Star.`);
    }
    return { text, notes };
}

export interface CardSuggestion { label: string; detail: string | null; value: string }
/** Suggestions as someone types: nicknames, then known cards and Pokémon whose name starts with the text, then ones containing it. */
export function suggestCards(input: string, cards: readonly { name: string; number: string; set: string }[] = [], limit = 8): CardSuggestion[] {
    const query = input.trim().toLowerCase().replace(/\s+/g, " ");
    if (query.length < 2) return [];
    const found: CardSuggestion[] = [];
    const add = (item: CardSuggestion) => { if (found.length < limit && !found.some(other => other.value.toLowerCase() === item.value.toLowerCase())) found.push(item); };
    for (const { nickname, card } of CARD_NICKNAMES) if (nickname.startsWith(query)) add({ label: nickname[0]!.toUpperCase() + nickname.slice(1), detail: card, value: card });
    const known = cards.map(card => ({ label: `${card.name} ${card.number}`, detail: card.set, value: `${card.name} ${card.number} ${card.set}` }));
    const species = POKEMON_NAMES.map(name => ({ label: name, detail: null, value: name }));
    const starts = (item: CardSuggestion) => item.label.toLowerCase().startsWith(query) || item.value.toLowerCase().startsWith(query);
    const inside = (item: CardSuggestion) => ` ${item.value.toLowerCase()}`.includes(` ${query}`);
    // A Pokémon first when its name is what's typed so far, then that Pokémon's well-known cards.
    for (const item of species) if (starts(item)) { add(item); break; }
    for (const item of known) if (starts(item)) add(item);
    for (const item of species) if (starts(item)) add(item);
    for (const item of known) if (inside(item)) add(item);
    // A misspelled first word still finds its Pokémon, and what was typed after it stays.
    if (found.length < 3 && query.length >= 5) {
        const fixed = correctPokemonWord(query.split(" ")[0]!);
        if (fixed) { const value = tidyCardText(input).text, rest = value.startsWith(fixed) ? value.slice(fixed.length).trim() : ""; add({ label: fixed, detail: rest || null, value: rest ? `${fixed} ${rest}` : fixed }); }
    }
    return found;
}
