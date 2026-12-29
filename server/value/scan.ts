import { digest, observe, printing, rememberScan } from "../db/observations.ts";
import { runCardScan } from "../ai/text.ts";
import { CONDITION_CODES, type ConditionCode } from "../../shared/photo-grade.ts";
import type { ValueTarget } from "../../shared/market-value.ts";
import { randomUUID } from "node:crypto";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { sameCardNumber } from "../../shared/card-number.ts";
import { sameCatalogName } from "../identity/catalog-name.ts";
import { knownExpansionName, observedSetName, setsAgree } from "../../shared/sets.ts";
import { sameSet } from "../search/catalog/pkmnprices-catalog.ts";
import { CLASSIC_REPRINTS, hasClassicReprint } from "./dated-catalog.ts";
import { printingOptions, setNames, ValueInputError, withBaseSetEditions, type PrintingOption } from "./service.ts";

// Check value's quick scan: one photo of the front, read once by the cheap model for what the
// card is and a rough condition. No grading rubric, no close-ups: the full grade stays on the
// Grade a card tab. The reading then goes through the same printing search as typed text.

export const CARD_SCAN_SCHEMA_NAME = "card_value_scan_v2";
const nullableText = { type: ["string", "null"], maxLength: 100 };
export const CARD_SCAN_SCHEMA = {
    type: "object", additionalProperties: false,
    required: ["isCard", "name", "number", "set", "finish", "firstEdition", "shadowless", "slab", "condition", "problem"],
    properties: {
        isCard: { type: "boolean" },
        name: nullableText, number: nullableText, set: nullableText,
        finish: { type: ["string", "null"], enum: ["holo", "reverse-holo", "non-holo", null] },
        firstEdition: { type: "boolean" },
        shadowless: { type: ["boolean", "null"] },
        slab: { type: ["object", "null"], additionalProperties: false, required: ["grader", "grade"], properties: {
            grader: { type: "string", enum: ["PSA", "CGC", "BGS", "SGC", "other"] }, grade: { type: ["string", "null"], maxLength: 8 } } },
        condition: { type: ["string", "null"], enum: [...CONDITION_CODES, null] },
        problem: { type: ["string", "null"], maxLength: 160 },
    },
};
/** How to read a card's identity and rough condition from one photo; the intake labeler for training photos reads cards the same way. */
export const CARD_READING_RULES = `- name: the card's name exactly as printed, without the HP or stage (for example "Charizard", "Umbreon VMAX", "Dark Blastoise"). Include a trainer's possessive when printed ("Misty's Psyduck").
- number: the collector number as printed in the bottom corner, keeping the slash and total ("4/102", "215/203", "TG13/TG30", "SWSH050"). null when it can't be read; never invent one.
- set: the set's name only when it is printed or certain from the set symbol and number, like "Base Set" or "Evolving Skies"; otherwise null.
- finish: "holo" when the artwork itself is foil, "reverse-holo" when the frame around the art is foil but the art isn't, "non-holo" otherwise; null when you can't tell.
- firstEdition: true only when the "Edition 1" stamp is visible. shadowless: for 1999 Base Set cards only, true when the art box has no drop shadow on its right side, false when it does; null for any other card.
- slab: when the card is sealed in a grading company's case, its grader and the grade on the label; otherwise null.
- condition: for a raw card, the condition a careful seller would list from this one photo: NM, LP, MP, HP or DMG. One photo hides small flaws, so judge only what you see, and use LP or worse only for wear you can actually see. null for a slab.`;
export const CARD_SCAN_INSTRUCTIONS = `A collector photographed the front of one trading card with a phone to look up its market value. Read the card itself; never guess beyond what the photo shows.
- isCard: false when there is no trading card in the photo, or it is too blurry, dark or cut off to read; then say why in "problem" in one short sentence the collector can act on, like "The card number is cut off; take the photo again with the whole card in frame."
${CARD_READING_RULES}
- footer: for modern cards with a printed three-letter expansion code and numeric fraction, transcribe only CODE LANGUAGE NUMBER/TOTAL from the bottom edge, preserving zeros. Include partial text if cut off. Never infer this from artwork, name or memory. For other formats use null.
- labelIdentity: only for the same format on a grading label, copy CODE LANGUAGE #NUMBER, excluding the certificate. Read the company and grade separately into slab. Never copy from the footer to fill gaps. Otherwise null.
- problem: null when the card was read cleanly.`;

export interface CardScanReading {
    name: string; number: string | null; set: string | null; finish: PrintingOption["finish"] | null; firstEdition: boolean; shadowless: boolean | null;
    printedFooter?: true;
    slab: { grader: "PSA" | "CGC" | "BGS" | "SGC" | "other"; grade: string | null } | null; condition: ConditionCode | null;
}
export class CardScanUnreadable extends Error {}

export function parseCardScan(output: unknown): CardScanReading {
    const value = output as Record<string, any> | null;
    if (!value || typeof value !== "object") throw new CardScanUnreadable("The photo couldn't be read. Try again.");
    const text = (item: unknown) => typeof item === "string" && item.trim() ? item.trim().slice(0, 100) : null;
    const name = text(value.name);
    if (value.isCard !== true || !name) throw new CardScanUnreadable(text(value.problem) ?? "No card could be read in that photo. Fill the frame with the card's front and try again.");
    const slab = value.slab && typeof value.slab === "object" && ["PSA", "CGC", "BGS", "SGC", "other"].includes(value.slab.grader)
        ? { grader: value.slab.grader, grade: text(value.slab.grade) } : null;
    return { name, number: text(value.number), set: text(value.set),
        finish: ["holo", "reverse-holo", "non-holo"].includes(value.finish) ? value.finish : null,
        firstEdition: value.firstEdition === true, shadowless: typeof value.shadowless === "boolean" ? value.shadowless : null,
        slab, condition: CONDITION_CODES.includes(value.condition) ? value.condition : null };
}

export type ScanEdition = "unlimited" | "shadowless" | "first-edition";
/** A printing's edition: PKMNPrices files Base Set's Shadowless copies on their own record. */
export const editionOf = (option: PrintingOption): ScanEdition =>
    option.firstEdition || option.edition === "first-edition" ? "first-edition" : option.edition === "shadowless" || /shadowless/i.test(option.set) ? "shadowless" : "unlimited";
/** The edition the photo points to, when it shows one. */
export function scanEdition(reading: CardScanReading): ScanEdition | null {
    if (reading.firstEdition) return "first-edition";
    return reading.shadowless === true ? "shadowless" : reading.shadowless === false ? "unlimited" : null;
}
/** A set's name without edition words or codes: "Base Set (Shadowless)" and "Base Set" are one set family. */
const setFamily = (set: string) => set.toLowerCase().replace(/\b(?:shadowless|unlimited|(?:1st|first)\s+edition)\b/g, " ").replace(/[^a-z0-9]+/g, " ").trim();

/** Catalog set names carry codes and suffixes ("SWSH07: Evolving Skies", "Base Set (Shadowless)"). */
function sameScannedSet(catalogSet: string, read: string): boolean {
    const family = setFamily(catalogSet), set = setFamily(read);
    return !set || family.includes(set) || set.includes(family) || setsAgree(catalogSet, read) || sameSet(catalogSet, read) || setNames(catalogSet, read);
}
/** A slab's label names the set, and a 1st Edition stamp is never on a reprint. Otherwise the photo can't rule the reprint out. */
const maybeReprint = (reading: CardScanReading) => !reading.slab && !reading.firstEdition
    && !/\b(?:celebrations?|classic collection)\b/i.test(reading.set ?? "") && hasClassicReprint(reading.name, reading.number);

/** The printings that fit what the photo shows. A printing of another finish or set is dropped unless nothing would be left.
 * Every edition of the card stays: one front photo can't settle 1st Edition, Shadowless or Unlimited for sure, so the
 * edition the photo points to comes first and the collector can switch. */
export function narrowByScan(options: PrintingOption[], reading: CardScanReading): PrintingOption[] {
    const keep = (list: PrintingOption[], test: (option: PrintingOption) => boolean) => list.some(test) ? list.filter(test) : list;
    let left = options;
    const set = reading.set;
    // A Classic Collection reprint looks like its original, set symbol included, so it stays a choice beside it.
    if (set) left = keep(left, option => sameScannedSet(option.set, set)).concat(left.some(option => sameScannedSet(option.set, set)) && maybeReprint(reading)
        ? left.filter(option => option.set === CLASSIC_REPRINTS && !sameScannedSet(option.set, set)) : []);
    // The finish settles it only inside one set: which set it is was read from more than the shine.
    if (reading.finish) {
        const fits = (option: PrintingOption) => option.finish === reading.finish, whole = left;
        left = whole.filter(option => fits(option) || !whole.some(other => setFamily(other.set) === setFamily(option.set) && fits(other)));
        left = [...left.filter(fits), ...left.filter(option => !fits(option))];
    }
    const guess = scanEdition(reading);
    return guess ? [...left.filter(option => editionOf(option) === guess), ...left.filter(option => editionOf(option) !== guess)] : left;
}

/** The selection to open on: a slab's grade. A raw card opens on every condition: one quick photo is no condition call,
 * and the value page doesn't make one (the Grade a card tab does). */
export function scanTarget(reading: CardScanReading): ValueTarget | null {
    if (reading.slab && reading.slab.grader !== "other" && reading.slab.grade && /^(?:10|[1-9](?:\.5)?)$/.test(reading.slab.grade))
        return { kind: "graded", grader: reading.slab.grader, grade: reading.slab.grade, qualifier: null };
    return null;
}

export function readCardPhoto(photo: unknown): string {
    const match = typeof photo === "string" && /^data:image\/(jpeg|png|webp);base64,([a-z0-9+/]+={0,2})$/i.exec(photo);
    if (!match || match[2]!.length % 4 !== 0) throw new ValueInputError("The photo couldn't be read. Take it again.");
    if (Buffer.byteLength(match[2]!, "base64") > 4 * 1024 * 1024) throw new ValueInputError("That photo is too large. Take it again.");
    return photo as string;
}

// Only the interactive scan asks for literal evidence. Training uses the original schema.
const photoSchema = { ...CARD_SCAN_SCHEMA, required: [...CARD_SCAN_SCHEMA.required, "footer", "labelIdentity"],
    properties: { ...CARD_SCAN_SCHEMA.properties, footer: nullableText, labelIdentity: nullableText } };

export async function scanCard(photo: string, signal?: AbortSignal, run = runCardScan): Promise<CardScanReading> {
    const output = await run({ instructions: CARD_SCAN_INSTRUCTIONS, schema: photoSchema, schemaName: CARD_SCAN_SCHEMA_NAME,
        prompt: JSON.stringify({ task: "read-card-for-value" }), images: [photo] }, signal);
    const reading = parseCardScan(output);
    const { footer, labelIdentity } = output as { footer?: string | null; labelIdentity?: string | null };
    if (!footer && !labelIdentity) {
        // English SV and ME expansions print a code next to the fraction. A guessed
        // expansion and number alone cannot stand in for that line.
        const name = reading.set && observedSetName(reading.set);
        if (!name || !(setsAgree(name, "151") || knownExpansionName("SV " + name) || knownExpansionName("ME " + name))) return reading;
    }
    const bottom = /^([A-Z]{3})\s+EN\s+(\d{1,3}\/\d{1,3})$/i.exec(footer?.trim() ?? "");
    const set = bottom && observedSetName(bottom[1]!);
    if (!bottom || !set || set === bottom[1] || bottom[2]!.split("/").some(part => Number(part) === 0))
        throw new CardScanUnreadable("Check the English set code and full card number. Scan again with the bottom edge in focus.");
    const number = bottom[2]!;
    if (labelIdentity) {
        const label = /^([A-Z]{3})\s+EN\s+#?(\d{1,3})$/i.exec(labelIdentity.trim());
        if (!label || label[1]!.toUpperCase() !== bottom[1]!.toUpperCase() || !sameCardNumber(label[2], number))
            throw new CardScanUnreadable("Check the set code and number on the slab against the card. Scan both together.");
        if (!scanTarget(reading))
            throw new CardScanUnreadable("Scan again with the grading company and printed grade in focus.");
    }
    return { ...reading, printedFooter: true, set, number };
}

/** `otherSet`: no match is in the set the photo showed, so nothing opens until the collector picks. */
export interface CardScanResult { id: string; reading: CardScanReading; options: PrintingOption[]; target: ValueTarget | null; otherSet?: true }
/** Photo to printing choices in one call: the reading, the printings that fit it, and the selection to open on. */
export async function scanForValue(photo: string, signal?: AbortSignal, deps = { read: scanCard, printings: printingOptions }): Promise<CardScanResult> {
    const id = randomUUID();
    const { printedFooter, ...reading } = await withProviderContext({ searchId: id }, () => withAiUsageContext({ searchId: id }, () => deps.read(photo, signal)));
    // A transcription can use typographic apostrophes. The catalog searches the
    // literal spelling, so send the same possessive as a keyboard search.
    const name = reading.name.replace(/[‘’ʼ]/g, "'");
    let options = await deps.printings({ name, number: reading.number, set: reading.set }, signal);
    // A misread set shouldn't sink a clear name and number.
    if (!printedFooter && !options.length && reading.set) options = await deps.printings({ name, number: reading.number }, signal);
    options = await withBaseSetEditions(options, deps.printings, signal);
    if (options.length && maybeReprint(reading) && !options.some(option => option.set === CLASSIC_REPRINTS))
        options = [...options, ...(await deps.printings({ name, number: reading.number, set: CLASSIC_REPRINTS }, signal)).filter(option => option.set === CLASSIC_REPRINTS)];
    if (printedFooter && reading.set) {
        const set = reading.set;
        options = options.filter(card => sameCatalogName(card.name, name) && setsAgree(card.set, set) &&
            card.number.includes("/") && sameCardNumber(card.number, reading.number) && (!reading.finish || reading.finish === card.finish));
    }
    const matches = narrowByScan(options, reading);
    const otherSet = Boolean(reading.set && matches.length) && !matches.some(option => sameScannedSet(option.set, reading.set!));
    observe(() => rememberScan(id, {
        photoHash: digest(photo), reading: printing(reading), options: matches.map(printing),
        resolved: matches.length === 1 && !otherSet ? printing(matches[0]) : null }));
    return { id, reading: { ...reading, condition: null }, options: matches, target: scanTarget(reading), ...(otherSet && { otherSet }) };
}
