import { CONDITION_CODES, type ConditionCode } from "./photo-grade.ts";

// How much each card loses from one condition to the next. A card with few sales leans on cards like it: same era, set,
// year, finish, rarity and price. The more of its own sales it has, the more they decide. The learned numbers come from
// past sales and are passed in, never written here.

/** What was learned from past sales. `mean` and `spread` are base64 lists of 32-bit numbers: one block of four steps
 * (NM to LP, LP to MP and so on) for each effect, in the order `effectsOf` counts them, then the four pooled gaps. */
export interface GapModel {
    sets: string[]; rarities: string[]; years: [first: number, last: number]; firstPrice: number; priceStep: number; prices: number;
    /** Added doubt for a set, finish, rarity or year the model hasn't seen. */
    unknown: Record<"set" | "fin" | "rar" | "year", number[][]>;
    /** How far one card strays from cards like it. */
    own: number[][];
    mean: string; spread: string;
    /** How far one sale strays from its price (log variance), and how far a condition's price does however many sales it has. */
    soldOlder: number; soldModern: number; floor: number;
}
export interface GapTraits { modern: boolean; set: string | null; year: number | null; finish: "holo" | "reverse" | "non-holo"; rarity: string | null }
/** One condition's price from its own sales alone, and how many it rests on. */
export interface OwnPrice { price: number; sales: number }

const FINISHES = ["holo", "reverse", "non-holo"], STEPS = CONDITION_CODES.length - 1;
type Matrix = number[][];
const numbers = (text: string) => new Float32Array(Uint8Array.from(atob(text), letter => letter.charCodeAt(0)).buffer);
const decoded = new WeakMap<GapModel, { mean: Float32Array; spread: Float32Array }>();
const read = (model: GapModel) => {
    let found = decoded.get(model);
    if (!found) decoded.set(model, found = { mean: numbers(model.mean), spread: numbers(model.spread) });
    return found;
};

/** Which learned effects this card takes part in, each with its share, and the doubt added for the ones not seen before. */
function effectsOf(model: GapModel, traits: GapTraits, logPrice: number) {
    const at: { effect: number; share: number }[] = [{ effect: traits.modern ? 0 : 1, share: 1 }], doubt: Matrix[] = [model.own];
    const add = (first: number, index: number, kind: keyof GapModel["unknown"]) => index < 0 ? doubt.push(model.unknown[kind]) : at.push({ effect: first + index, share: 1 });
    let first = 2;
    add(first, model.sets.indexOf(traits.set ?? ""), "set"); first += model.sets.length;
    add(first, FINISHES.indexOf(traits.finish), "fin"); first += FINISHES.length;
    add(first, model.rarities.indexOf(traits.rarity ?? ""), "rar"); first += model.rarities.length;
    const [from, to] = model.years;
    add(first, traits.year ? Math.min(Math.max(traits.year, from), to) - from : -1, "year"); first += to - from + 1;
    const place = Math.min(Math.max((logPrice - model.firstPrice) / model.priceStep, 0), model.prices - 1), low = Math.min(Math.floor(place), model.prices - 2);
    at.push({ effect: first + low, share: 1 - (place - low) }, { effect: first + low + 1, share: place - low });
    return { at, doubt, pooled: (first + model.prices) * STEPS };
}

/** What cards like this one say: the log gap of each condition below Near Mint, and how sure that is. */
function likeCards(model: GapModel, traits: GapTraits, logPrice: number): { gaps: number[]; doubt: Matrix } {
    const { mean, spread } = read(model), { at, doubt, pooled } = effectsOf(model, traits, logPrice), size = pooled + STEPS;
    const cell = (a: number, b: number) => { const row = Math.min(a, b), column = Math.max(a, b); return spread[row * size - row * (row - 1) / 2 + column - row]!; };
    // A condition's gap is every step down to it, plus its pooled gap.
    const parts = CONDITION_CODES.map((_, place) => place === 0 ? [] : [
        ...at.flatMap(({ effect, share }) => Array.from({ length: place }, (_, step) => ({ index: effect * STEPS + step, share: -share }))),
        { index: pooled + place - 1, share: 1 }]);
    return {
        gaps: parts.map(list => list.reduce((sum, part) => sum + part.share * mean[part.index]!, 0)),
        doubt: parts.map((row, i) => parts.map((column, j) => doubt.reduce((sum, extra) => sum + extra[i]![j]!, 0)
            + row.reduce((sum, a) => sum + column.reduce((inner, b) => inner + a.share * b.share * cell(a.index, b.index), 0), 0))),
    };
}

const FREE = 100;
/** A sale count past this says no more about where the card's price level is. */
const LEVEL_SALES = 10;

/** What a card's other conditions say one of them sells for, through this card's own gaps, and how many sales that is
 * worth. Null when no other condition has sold. */
export function otherConditionsPrice(model: GapModel, traits: GapTraits, ownPrices: Partial<Record<ConditionCode, OwnPrice>>, condition: ConditionCode): { price: number; worth: number } | null {
    const seen = CONDITION_CODES.flatMap((code, place) => { const own = ownPrices[code]; return own && own.sales > 0 && own.price > 0 ? [{ code, place, log: Math.log(own.price), sales: own.sales }] : []; });
    const others = seen.filter(item => item.code !== condition);
    if (!others.length) return null;
    const pooled = pooledGaps(model), weight = (sales: number) => Math.min(sales, LEVEL_SALES);
    const level = seen.reduce((sum, item) => sum + weight(item.sales) * (item.log - pooled[item.place]!), 0) / seen.reduce((sum, item) => sum + weight(item.sales), 0);
    const { gaps, doubt } = likeCards(model, traits, level), oneSale = traits.modern ? model.soldModern : model.soldOlder;
    // The card's level isn't known, so every condition shares one free number; each sale seen then narrows both.
    let mean = gaps.map(gap => gap + level), cover = doubt.map(row => row.map(value => value + FREE));
    for (const { place, log, sales } of others) {
        const total = cover[place]![place]! + oneSale / sales + model.floor, gain = cover.map(row => row[place]! / total), miss = log - mean[place]!, row = cover[place]!;
        mean = mean.map((value, i) => value + gain[i]! * miss);
        cover = cover.map((values, i) => values.map((value, j) => value - gain[i]! * row[j]!));
    }
    const place = CONDITION_CODES.indexOf(condition);
    return { price: Math.exp(mean[place]!), worth: oneSale / (cover[place]![place]! + model.floor) };
}

const pooledGaps = (model: GapModel) => { const { mean } = read(model); return [0, ...mean.slice(mean.length - STEPS)]; };

/** A price resting on `votes` (its own sales, and TCGplayer's as one), joined by what the other conditions say. */
export const joinOtherConditions = (price: number, votes: number, other: { price: number; worth: number } | null) =>
    other ? Math.exp((votes * Math.log(price) + other.worth * Math.log(other.price)) / (votes + other.worth)) : price;
