import { digest, observe, printing } from "../db/observations.ts";
import { runCardScan } from "../ai/text.ts";
import { CONDITION_CODES, type ConditionCode } from "../../shared/photo-grade.ts";
import type { ValueTarget } from "../../shared/market-value.ts";
import { randomUUID } from "node:crypto";
import { withAiUsageContext } from "../ai/usage-context.ts";
import { withProviderContext } from "../lib/provider-context.ts";
import { printingOptions, ValueInputError, type PrintingOption } from "./service.ts";

// Check value's quick scan: one photo of the front, read once by the cheap model for what the
// card is and a rough condition. No grading rubric, no close-ups: the full grade stays on the
// Grade a card tab. The reading then goes through the same printing search as typed text.

export const CARD_SCAN_SCHEMA_NAME = "card_value_scan_v1";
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
- problem: null when the card was read cleanly.`;

export interface CardScanReading {
    name: string; number: string | null; set: string | null; finish: PrintingOption["finish"] | null; firstEdition: boolean; shadowless: boolean | null;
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

/** The printings that fit what the photo shows. A printing of another finish or set is dropped unless nothing would be left.
 * Every edition of the card stays: one front photo can't settle 1st Edition, Shadowless or Unlimited for sure, so the
 * edition the photo points to comes first and the collector can switch. */
export function narrowByScan(options: PrintingOption[], reading: CardScanReading): PrintingOption[] {
    const keep = (list: PrintingOption[], test: (option: PrintingOption) => boolean) => list.some(test) ? list.filter(test) : list;
    let left = options;
    if (reading.finish) left = keep(left, option => option.finish === reading.finish);
    if (reading.set) {
        // Catalog set names carry codes and suffixes ("SWSH07: Evolving Skies", "Base Set (Shadowless)").
        const set = setFamily(reading.set);
        if (set) left = keep(left, option => { const family = setFamily(option.set); return family.includes(set) || set.includes(family); });
    }
    const guess = scanEdition(reading);
    return guess ? [...left.filter(option => editionOf(option) === guess), ...left.filter(option => editionOf(option) !== guess)] : left;
}

const BASE_SET = /^base set(?: \(shadowless\))?$/i;
const localNumber = (number: string) => number.split("/")[0]!.trim().toLowerCase().replace(/^0+(?=\w)/, "");
/** Base Set's Unlimited copies are on one catalog record and its Shadowless and 1st Edition copies on another, and a
 * name-and-number search finds only one of them. Bring in the other so every edition is a choice. */
export async function withBaseSetEditions(options: PrintingOption[], printings: typeof printingOptions, signal?: AbortSignal): Promise<PrintingOption[]> {
    const known = options.find(option => BASE_SET.test(option.set));
    if (!known) return options;
    const sets = ["Base Set", "Base Set (Shadowless)"].filter(set => !options.some(option => option.set.toLowerCase() === set.toLowerCase()));
    const found = (await Promise.all(sets.map(set => printings({ name: known.name, number: known.number, set }, signal).catch(() => []))))
        .flat().filter(option => BASE_SET.test(option.set) && localNumber(option.number) === localNumber(known.number));
    const all = [...options, ...found];
    return all.filter((option, index) => all.findIndex(other => other.catalogId === option.catalogId && other.finish === option.finish && other.firstEdition === option.firstEdition) === index);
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

export async function scanCard(photo: string, signal?: AbortSignal, run = runCardScan): Promise<CardScanReading> {
    return parseCardScan(await run({ instructions: CARD_SCAN_INSTRUCTIONS, schema: CARD_SCAN_SCHEMA, schemaName: CARD_SCAN_SCHEMA_NAME,
        prompt: JSON.stringify({ task: "read-card-for-value" }), images: [photo] }, signal));
}

export interface CardScanResult { id: string; reading: CardScanReading; options: PrintingOption[]; target: ValueTarget | null }
/** Photo to printing choices in one call: the reading, the printings that fit it, and the selection to open on. */
export async function scanForValue(photo: string, signal?: AbortSignal, deps = { read: scanCard, printings: printingOptions }): Promise<CardScanResult> {
    const id = randomUUID();
    const reading = await withProviderContext({ searchId: id }, () => withAiUsageContext({ searchId: id }, () => deps.read(photo, signal)));
    let options = await deps.printings({ name: reading.name, number: reading.number, set: reading.set }, signal);
    // A misread set shouldn't sink a clear name and number.
    if (!options.length && reading.set) options = await deps.printings({ name: reading.name, number: reading.number }, signal);
    options = await withBaseSetEditions(options, deps.printings, signal);
    const matches = narrowByScan(options, reading);
    observe(() => ({ table: "scan_identifications", key: digest(id), search: id, data: {
        photoHash: digest(photo), reading: printing(reading), options: matches.map(printing),
        resolved: matches.length === 1 ? printing(matches[0]) : null } }));
    return { id, reading: { ...reading, condition: null }, options: matches, target: scanTarget(reading) };
}
