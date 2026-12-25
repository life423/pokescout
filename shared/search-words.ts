import { labelGrades, SLAB_TEXT, type CardSearchRequest, type RawConditionFilter } from "./card-search.ts";
import { isExpansionName } from "./sets.ts";

// The words of a typed search that Find understands on its own, without the AI. The search box lights these
// words up and the server reads them with the same rules, so a lit word is always one the search will use.

export type WordKind = "printing" | "edition" | "finish" | "condition" | "price";
export type WordFields = Partial<Pick<CardSearchRequest, "set" | "number" | "edition" | "finish" | "grader" | "grade" | "condition" | "minPrice" | "maxPrice">>;
export interface SearchWord { kind: WordKind; start: number; end: number; fields: WordFields }

// Consume the complete qualifier before matching bare "holo".
const reverseSuffix = /(?:\s*\(\s*(?:reverse|rev)\.?\s*\)|\s*\[\s*(?:reverse|rev)\.?\s*\]|[\s\u2010-\u2015-]+(?:reverse|rev)\b)/i;
const foil = /(?:holo(?:graphic|foil)?|foil)\b/i;
/** A finish as sellers and collectors write it. */
export const FINISH_WORDS = String.raw`\b(?:(?:reverse|rev\.?|non)[\s\u2010-\u2015-]*${foil.source}|(?:(?:regular|normal)[ -]+)?${foil.source}${reverseSuffix.source}?)`;
/** A collector number: "#4", "no. 4" or a printed fraction. */
export const COLLECTOR = /(?:(?:#|\bno\.(?!\s*\d+\s+trainer\b)|\bnumber\b)\s*([a-z]{0,5}\d+[a-z]?(?:\s*\/\s*[a-z]{0,5}\d+[a-z]?)?)|\b([a-z]{0,5}\d+[a-z]?\s*\/\s*[a-z]{0,5}\d+[a-z]?))\b/gi;

const NEGATED = /\b(?:not|no|without|exclude|excluding|except|isn['’]?t|rather than|instead of)\s+(?:an?\s+|the\s+)?$/i;
const YEARLIKE = /^(?:19|20)\d{2}$/;

// Prices. A dollar sign, or a word that can only be about money, is required: "151" and "4/102" are card details.
const AMOUNT = String.raw`(\$?)\s?(\d{1,3}(?:,\d{3})+|\d{1,6})(\.\d{1,2})?(k\b)?(?![\d,/]*\d|\s*[/%]|\s*hp\b|\.\d)`;
const MONEY = String.raw`(?:\s*(?:dollars|bucks|usd)\b)?`;
const LEAD = String.raw`(?:\b(?:for|priced|price|costing)\s+)?`;
const priceRules: { form: RegExp; read: (amounts: number[], signs: boolean, raw: string[], match: string) => [number | null, number | null] | null }[] = [
    { form: new RegExp(`${LEAD}(?:\\b(?:between|from)\\s*)?(?<![\\w#/.$-])${AMOUNT}\\s*(?:-|–|—|to|and)\\s*${AMOUNT}${MONEY}`, "gi"),
        read: ([a, b], signs, raw, match) => {
            // Without a dollar sign, "1999-2000" is two years and "4 and 5" could be anything.
            if (!signs && !/dollars|bucks|usd/i.test(match) && (YEARLIKE.test(raw[0]!) || b! <= a! || !/^\s*(?:for\s+|price\s+)?between\b|\d\s*[-–—]\s*\d/i.test(match) || a! < 10)) return null;
            return [Math.min(a!, b!), Math.max(a!, b!)];
        } },
    { form: new RegExp(`${LEAD}\\b(?:under|below|less than|up ?to|no more than|not over|at most|cheaper than|within|budget(?: of| is)?|max(?:imum)?(?: price)?(?: of)?)\\s*:?\\s*${AMOUNT}${MONEY}`, "gi"),
        read: ([a]) => [null, a!] },
    { form: new RegExp(`${LEAD}\\b(over|above|more than|at least|starting at|from|min(?:imum)?(?: price)?(?: of)?)\\s*:?\\s*${AMOUNT}${MONEY}`, "gi"),
        read: ([a], signs, raw, match) => !signs && (/^from\b/i.test(match) || YEARLIKE.test(raw[0]!)) && !/dollars|bucks|usd/i.test(match) ? null : [a!, null] },
    { form: new RegExp(`(?<![\\w#/.$-])${AMOUNT}${MONEY}\\s*(?:max(?:imum)?|or less|or under|and under|or below|tops|budget)(?!\\w)`, "gi"), read: ([a]) => [null, a!] },
    { form: new RegExp(`(?<![\\w#/.$-])${AMOUNT}${MONEY}\\s*(?:\\+|(?:or more|and up|and over|or higher|min(?:imum)?)\\b)`, "gi"),
        read: ([a], signs, _raw, match) => signs || !/\+$/.test(match) ? [a!, null] : null },
    { form: new RegExp(`${LEAD}(?<![\\w#/.$-])${AMOUNT}${MONEY}`, "gi"), read: ([a], signs, _raw, match) => signs || /dollars|bucks|usd/i.test(match) ? [null, a!] : null },
];
/** Every form of AMOUNT is four groups, after any the rule adds before it. */
function amountsIn(groups: (string | undefined)[]) {
    const values: number[] = [], raw: string[] = [];
    let signs = false;
    for (let at = 0; at + 3 < groups.length; at += 4) {
        if (groups[at + 1] === undefined) continue;
        signs ||= groups[at] === "$";
        raw.push(groups[at + 1]!);
        values.push(Math.round(Number(groups[at + 1]!.replace(/,/g, "") + (groups[at + 2] ?? "")) * (groups[at + 3] ? 1000 : 1) * 100) / 100);
    }
    return { values, signs, raw };
}

const GRADES: [RegExp, RawConditionFilter, RawConditionFilter][] = [
    [/near[ -]?mint|nm/, "near-mint", "mint-or-near-mint"], [/mint/, "mint", "mint"],
    [/light(?:ly)?[ -]play(?:ed)?|lp/, "lightly-played", "lightly-played-or-better"],
    [/moderate(?:ly)?[ -]play(?:ed)?|mp/, "moderately-played", "moderately-played-or-better"],
    [/(?:heavily|heavy|highly)[ -]play(?:ed)?|hp/, "heavily-played", "exclude-damaged"],
];
const wear = GRADES.map(([form]) => form.source).join("|");
const OR_BETTER = new RegExp(`(?:\\bat least\\s+(${wear})\\b|\\b(${wear})(?:\\s*\\+(?!\\w)|\\s+(?:or|and)\\s+(?:better|higher|nicer|above|up)\\b))`, "gi");
const MINT_PAIR = /\b(?:mint\s*(?:or|\/|and)\s*(?:near[ -]mint|nm)|(?:near[ -]mint|nm)\s*(?:or|\/|and)\s*mint)\b/gi;
// Words that turn a request around. "No 4" is a card number.
const REFUSED = String.raw`(?:(?:(?:do|does|is|are|must|should)\s+)?not|no(?!\s*\d)|nor|never|none|nothing|without|exclud(?:e[sd]?|ing)|except(?:\s+for)?|avoid(?:ing)?|skip(?:ping)?|minus|(?:any|anything|everything|all)\s+but|(?:other|rather)\s+than|instead\s+of|[a-z]+n['’]t|(?:is|are|was|do|does|ca|wo)nt)`;
// Words that can stand between the refusal and "damaged" without changing what is refused.
const FILLER = String.raw`(?:an?|the|any|be|to|me|want|show|include|too|very|really|overly|visibly|heavily|badly|severely|seriously|visible|obvious|major|heavy|severe|serious)`;
const FLAW = String.raw`(?:creas(?:es?|ed|ing)|bends?|bent|fold(?:s|ed)?|scratch(?:es|ed)?|scuff(?:s|ed)?|dent(?:s|ed)?|stain(?:s|ed)?|tears?|torn|marks?|marked|whitening|peeling|ink(?:ed)?|writing|stamp(?:s|ed)?|wear)`;
// "No creases, bends or damaged" refuses the whole list. "No stamp, damaged" does not: its comma starts a new wish.
const FLAWS = String.raw`(?:${FLAW}(?:\s*,\s*(?:${FILLER}\s+)*${FLAW})*\s*,?\s*(?:\b(?:or|and|nor)\b|[/&])\s*)`;
const NOT_DAMAGED = new RegExp(String.raw`\b${REFUSED}\s+(?:${FILLER}\s+)*(?:${FLAWS}(?:${FILLER}\s+)*)?(?:damaged?|damages|dmg)\b|\b(?:un|non)[ -]?damaged\b|\bdamage[ -]free\b|(?<=\s)[-−](?:damaged|dmg)\b`, "gi");
const NOT_GRADE_OR_DAMAGED = new RegExp(String.raw`\b(?:not|no|without|exclud(?:e|ing)|except|avoid)\s+((?:${wear})(?:\s*,\s*(?:${wear}))*)\s*,?\s*(?:\b(?:or|and|nor)\b|[/&])\s*(?:damaged|dmg)\b`, "gi");
const REFUSED_BEFORE = new RegExp(String.raw`\b${REFUSED}\b[^,;.!?]*$`, "i");

/** What the words say about damaged copies. "unclear" is a refusal that may or may not reach the word "damaged":
 * guessing there could search for exactly the copies the person wants left out. */
export function damageWish(text: string): "damaged" | "exclude-damaged" | "unclear" | null {
    const wishes = [...text.matchAll(/\b(?:damaged|dmg)\b/gi)];
    if (!wishes.length) return null;
    if (text.search(NOT_DAMAGED) >= 0) return "exclude-damaged";
    return wishes.some(match => REFUSED_BEFORE.test(text.slice(0, match.index))) ? "unclear" : "damaged";
}
const NOT_MINT = new RegExp(`\\b(?:not|isn['’]?t|exclude|excluding|except|(?:any|anything) but)\\s+(?:${wear})\\b`, "gi");
const PLAIN = new RegExp(`\\b(${wear})\\b`, "gi");
const gradeFor = (words: string) => GRADES.find(([form]) => new RegExp(`^(?:${form.source})$`, "i").test(words))!;

/** How each understood phrase is handled: `takes` is cut out before the AI reads the rest. */
interface Found extends SearchWord { takes?: boolean; plain?: string; note?: string }

function find(text: string): Found[] {
    const found: Found[] = [];
    const free = (start: number, end: number) => !found.some(word => start < word.end && end > word.start);
    const add = (start: number, length: number, word: Omit<Found, "start" | "end">) => {
        // A lead-in space belongs to the sentence, not the word.
        const lead = text.slice(start, start + length).search(/\S/), end = start + text.slice(start, start + length).trimEnd().length;
        if (lead >= 0 && free(start + lead, end)) found.push({ start: start + lead, end, ...word });
    };
    const slab = SLAB_TEXT.exec(text);
    if (slab) {
        const grader = slab[1]!.toLowerCase() === "beckett" ? "BGS" : slab[1]!.toUpperCase() as "PSA", grade = slab[2]!;
        const more = /^(?:\s*\+(?!\w)|\s+(?:or|and)\s+(?:better|higher|above|up)\b)/i.exec(text.slice(slab.index + slab[0].length))?.[0];
        if (labelGrades(grader).includes(grade) && !NEGATED.test(text.slice(0, slab.index)))
            found.push({ kind: "condition", start: slab.index, end: slab.index + slab[0].length + (more?.length ?? 0), fields: { grader, grade }, plain: `${grader} ${grade}`,
                ...(more && { note: `Graded searches compare one grade at a time, so this one looks for ${grader} ${grade}.` }) });
    }
    for (const match of text.matchAll(COLLECTOR)) {
        const number = (match[1] ?? match[2])!.replace(/\s+/g, "");
        // "9/10 condition" rates a copy; it doesn't number one.
        if (!/^(?:\d|10)\/10$/.test(number)) add(match.index, match[0].length, { kind: "printing", fields: { number } });
    }
    let minPrice: number | null = null, maxPrice: number | null = null;
    for (const { form, read } of priceRules) for (const match of text.matchAll(form)) {
        if (/\b(?:psa|cgc|bgs|beckett|graded?)\s*$/i.test(text.slice(0, match.index)) || NEGATED.test(text.slice(0, match.index)) || !free(match.index, match.index + match[0].length)) continue;
        const groups = match.slice(1), { values, signs, raw } = amountsIn(groups.length % 4 ? groups.slice(1) : groups);
        const range = values.length ? read(values, signs, raw, match[0].trim()) : null;
        // A second, different limit is a question for the person, not a guess.
        if (!range || range[0] !== null && minPrice !== null || range[1] !== null && maxPrice !== null) continue;
        minPrice = range[0] ?? minPrice; maxPrice = range[1] ?? maxPrice;
        add(match.index, match[0].length, { kind: "price", takes: true,
            fields: { ...(range[0] !== null && { minPrice: range[0] }), ...(range[1] !== null && { maxPrice: range[1] }) } });
    }
    // A slab's grade is its condition.
    if (!found.some(word => word.fields.grader)) {
        const one = (matches: Iterable<RegExpMatchArray>, word: (match: RegExpMatchArray) => Omit<Found, "start" | "end" | "kind"> | null) => {
            if (found.some(item => item.kind === "condition" && item.fields.condition)) return;
            for (const match of matches) {
                const next = word(match);
                if (next && free(match.index!, match.index! + match[0].length)) { add(match.index!, match[0].length, { kind: "condition", ...next }); return; }
            }
        };
        // Near mint before mint, then down the scale, the order the server settles a list in.
        const plain = [...text.matchAll(PLAIN)].filter(match => !healthPoints(text, match) && !NEGATED.test(text.slice(0, match.index)))
            .sort((a, b) => GRADES.indexOf(gradeFor(a[1]!)) - GRADES.indexOf(gradeFor(b[1]!)));
        one(text.matchAll(NOT_GRADE_OR_DAMAGED), match => /^(?:heavily[ -]played|hp)$/i.test(match[1]!)
            ? { takes: true, fields: { condition: "moderately-played-or-better" } }
            : { takes: true, fields: { condition: "exclude-damaged" }, note: `Damaged copies are left out. Find can't leave out “${match[1]}” as well, so those are included.` });
        // "Near mint, not damaged" is a search for near mint: the grade already leaves damaged copies out.
        one(text.matchAll(NOT_DAMAGED), match => /^\s+(?:corners?|edges?|borders?|back|front|surface)\b/i.test(text.slice(match.index! + match[0].length)) ? null
            : { takes: true, fields: plain.length ? {} : { condition: "exclude-damaged" } });
        one(text.matchAll(NOT_MINT), match => ({ takes: true, fields: {}, note: `Find can't leave out one condition, so “${match[0]}” isn't used. Every condition is included.` }));
        one(text.matchAll(OR_BETTER), match => healthPoints(text, match) ? null : { takes: true, fields: { condition: gradeFor((match[1] ?? match[2])!)[2] } });
        one(text.matchAll(MINT_PAIR), () => ({ fields: { condition: "mint-or-near-mint" } }));
        one(plain, match => ({ fields: { condition: gradeFor(match[1]!)[1] } }));
        if (damageWish(text) === "damaged") one(text.matchAll(/\b(?:damaged|dmg)\b/gi), () => ({ fields: { condition: "damaged" } }));
    } else for (const match of text.matchAll(NOT_DAMAGED)) add(match.index, match[0].length, { kind: "condition", takes: true, fields: {} });
    for (const [form, edition, plain] of [[/\b(?:1st|first)[ -]ed(?:ition|n)?\b\.?/i, "first-edition", "1st edition"], [/\bshadowless\b/i, "shadowless"], [/\bunlimited\b/i, "unlimited"]] as const) {
        const match = form.exec(text);
        if (!match || NEGATED.test(text.slice(0, match.index))) continue;
        add(match.index, match[0].length, { kind: "edition", fields: { edition }, ...(plain && !/edition/i.test(match[0]) && { plain }) });
        break;
    }
    const finishes = [...text.matchAll(new RegExp(FINISH_WORDS, "gi"))].map(match => ({ match,
        finish: /rev/i.test(match[0]) ? "reverse-holo" as const : /^non/i.test(match[0]) ? "non-holo" as const : "holo" as const }));
    if (finishes.length && finishes.every(({ match, finish }) => finish === finishes[0]!.finish && !NEGATED.test(text.slice(0, match.index))))
        add(finishes[0]!.match.index, finishes[0]!.match[0].length, { kind: "finish", fields: { finish: finishes[0]!.finish } });
    // A set comes after the card's name. The longest name wins, so "Base Set 2" isn't Base Set.
    const words = [...text.matchAll(/\S+/g)];
    for (let size = 5; size > 0; size--) for (let at = 1; at + size <= words.length; at++) {
        const start = words[at]!.index, last = words[at + size - 1]!, end = last.index + last[0].replace(/[,.;]$/, "").length;
        if (found.some(word => word.fields.set) || !free(start, end) || !isExpansionName(text.slice(start, end)) || NEGATED.test(text.slice(0, start))) continue;
        add(start, end - start, { kind: "printing", fields: { set: text.slice(start, end) } });
    }
    return found.sort((a, b) => a.start - b.start);
}
/** "120 HP" is the card's health, not heavy play. */
const healthPoints = (text: string, match: RegExpMatchArray) => /^hp$/i.test((match[1] ?? match[2])!) &&
    (/(?:^|[^/\d])\d{2,3}\s*$/.test(text.slice(0, match.index)) || /^\s*\d{2,3}\b/.test(text.slice(match.index! + match[0].length)));

/** The words of the search box that are already understood, in order. */
export const readSearchWords = (text: string): SearchWord[] => find(text).filter(word => Object.keys(word.fields).length)
    .map(({ kind, start, end, fields }) => ({ kind, start, end, fields }));

export const wordFields = (words: readonly SearchWord[]): WordFields => Object.assign({}, ...words.map(word => word.fields));

/** What the AI still has to read, with the phrases settled here cut out or put in plain words. */
export function takeSearchWords(text: string): { rest: string; fields: WordFields; notes: string[] } {
    let rest = "", at = 0;
    const fields: WordFields = {}, notes: string[] = [];
    for (const word of find(text)) {
        if (word.note) notes.push(word.note);
        if (word.takes) Object.assign(fields, word.fields);
        else if (!word.plain) continue;
        rest += text.slice(at, word.start) + (word.takes ? " " : word.plain);
        at = word.end;
    }
    return { rest: at ? (rest + text.slice(at)).replace(/\s+/g, " ").replace(/\s+([,.;])/g, "$1").replace(/[\s,;]+$/, "").trim() : text, fields, notes };
}

const price = (value: string | number) => `$${value}`;
/** The words for a choice, in a form the rules above read back the same way. Empty means no limit. */
export function wordsFor(kind: WordKind, choice: { set?: string; number?: string; edition?: string; finish?: string; grader?: string; grade?: string; condition?: string; minPrice?: string; maxPrice?: string }): string {
    if (kind === "edition") return { "first-edition": "1st Edition", shadowless: "Shadowless", unlimited: "Unlimited" }[choice.edition!] ?? "";
    if (kind === "finish") return { holo: "Holo", "reverse-holo": "Reverse holo", "non-holo": "Non-holo" }[choice.finish!] ?? "";
    if (kind === "condition") return choice.grader && choice.grader !== "raw" ? `${choice.grader} ${choice.grade}`
        : { mint: "Mint", "near-mint": "Near mint", "mint-or-near-mint": "Mint or near mint", "lightly-played": "Lightly played", "moderately-played": "Moderately played",
            "heavily-played": "Heavily played", damaged: "Damaged", "exclude-damaged": "Not damaged", "lightly-played-or-better": "Lightly played or better",
            "moderately-played-or-better": "Moderately played or better" }[choice.condition!] ?? "";
    if (kind === "printing") return [choice.set, choice.number].filter(Boolean).join(" ");
    if (kind === "price") return choice.minPrice && choice.maxPrice ? `${price(choice.minPrice)} to ${price(choice.maxPrice)}` : choice.maxPrice ? `under ${price(choice.maxPrice)}` : choice.minPrice ? `over ${price(choice.minPrice)}` : "";
    return "";
}
/** Swap one kind of word in the text for another, or add it to the end. */
export function withWords(text: string, kind: WordKind, words: string): string {
    const old = readSearchWords(text).filter(word => word.kind === kind);
    let next = text;
    for (const word of old.slice().reverse()) next = `${next.slice(0, word.start)}${word === old[0] ? words : ""}${next.slice(word.end)}`;
    if (!old.length && words) next = `${next.trimEnd()} ${words}`;
    return old.length && !words || old.length > 1 ? next.replace(/ {2,}/g, " ").trim() : next.trimStart();
}
/** The card's name: what is left once the understood words, a year and filler are taken out. */
export function cardName(text: string): string {
    let rest = text;
    for (const word of readSearchWords(text).reverse()) rest = `${rest.slice(0, word.start)} ${rest.slice(word.end)}`;
    return rest.replace(/\b(?:19|20)\d{2}(?:\s*[-–]\s*\d{2,4})?\b|\b(?:pok[eé]mon|cards?|tcg|ungraded|raw|graded|slab|cheap(?:est)?|best|deals?)\b/gi, " ")
        .replace(/[,;]/g, " ").replace(/\s+/g, " ").trim();
}
