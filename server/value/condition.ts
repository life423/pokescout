import { readCache, readCacheMany, writeCache } from "../lib/cache.ts";
import { createKeyedLock } from "../lib/keyed-lock.ts";
import { trackSharedWork } from "../lib/shared-work.ts";
import { createLimiter } from "../lib/concurrency.ts";
import { runSaleTitleRead } from "../ai/text.ts";
import type { ConditionClass } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import { keepTitleRead, savedTitleReads } from "./sales-db.ts";

// A raw sale's condition, from its title only (PKMNPrices gives no condition and no photos, and
// eBay's own listing fields may not be used to model prices). Two steps:
//  1. Rules: the plain words sellers use ("LP", "Near Mint", "Excellent", "Very Good", "Poor").
//  2. One cheap AI read of the title for what the rules left open. It also says whether the title
//     describes a slab, a lot, an altered card or a named printing the rules missed. Each sale is
//     read once: the answer is saved under its sale id for good.
// What neither can tell is "unknown", which still counts (estimate.ts gives it its own factor).

// A flaw the seller names outranks a grade word beside it ("NM (with bend)"). Bends, creases and tears make a card Damaged;
// lesser marks only withdraw a Near Mint claim, and the title read decides. A flaw the title rules out ("no creases",
// "crease-free", "do not bend") or that is the holder's ("damaged case") says nothing against the card.
const BROKEN = String.raw`dmg|damaged|creas(?:e[sd]?|ing)|bends?|bent|water damage|torn|tears?|rips?|ripped`;
const MARKED = String.raw`dent(?:s|ed)?|ding(?:s|ed)?|indents?|indentations?|peel(?:s|ing|ed)?|stain(?:s|ed)?|scratch(?:es|ed)?`;
const FLAW = `(?:${BROKEN}|${MARKED})`;
/** What a "no ..." list may also name. These say nothing by themselves, but "no folds or creases" has to be read to its end. */
const DENIED = String.raw`(?:${BROKEN}|${MARKED}|fold(?:s|ed|ing)?|whitening|scuff(?:s|ed|ing)?|scratching|marks?|wear|chip(?:s|ped|ping)?|damage|writing|ink|holes?|flaws?|defects?)`;
const FLAW_ADJECTIVE = String.raw`(?:(?:major|visible|big|bad|deep|heavy|obvious|noticeable|surface|corner|edge)\s+)?`;
const NOT_THE_CARD = new RegExp([
    String.raw`\b(?:no|not|non|never|zero|without|w\s?o|free (?:of|from))[\s-]+${FLAW_ADJECTIVE}${DENIED}\b(?:(?:\s*(?:,|&|\+|\band\b|\bor\b|\bnor\b))*\s*${FLAW_ADJECTIVE}${DENIED}\b)*`,
    String.raw`\b${DENIED}(?:\s*(?:&|\+|\band\b|\bor\b)\s*${DENIED})*[\s-]+free\b`,
    // A pack is ripped open: "pack fresh rip".
    String.raw`\b(?:pack[\s-]+fresh|fresh|pack)[\s-]+rips?\b`,
    String.raw`\b${FLAW}\s+(?:sleeve|case|holder|slab|top\s?loader|packaging|box)\b`,
].join("|"), "gi");
const DAMAGED = new RegExp(String.raw`\b(?:${BROKEN}|poor)\b`, "i"), FLAWED = new RegExp(String.raw`\b(?:${MARKED})\b`, "i");

/** A title without the card's own name and set, however the seller punctuates them: the "Tears" of "Misty's Tears" is no damage.
 * Only the whole name goes, so "Misty's Tears, small tear" still names one. A one-word name goes once.
 * Its numbers stay, or the "HP" in "Pikachu 225 HP" would lose its hit points and read as Heavily Played.
 * A comma stands for each word, so "HP Pikachu 225" doesn't close up into "HP 225". */
function withoutOwnNames(title: string, names: readonly string[]): string {
    const plain = (text: string) => text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
    return names.reduce((rest, name) => {
        // Not the catalog's own additions: "Espeon (H9)", "SV: Scarlet & Violet 151".
        const words = plain(name).toLowerCase().replace(/\([^)]*\)/g, " ").replace(/^[a-z0-9]+:/, "").match(/[a-z0-9]+/g);
        if (!words) return rest;
        const phrase = words.map((word, index) => index && word === "s" ? "(?:[^a-z0-9]*s)?" : `${index ? "[^a-z0-9]*" : ""}${word}`).join("");
        return rest.replace(new RegExp(`(?<![a-z0-9])${phrase}(?![a-z0-9])`, words.length > 1 ? "gi" : "i"), words.map(word => /^\d+$/.test(word) ? word : ",").join(" "));
    }, plain(title));
}

/** Sellers who follow TCGplayer's grades write "DM" for Damaged. Only capitals standing alone count: not "DM me" or "please DM", not
 * Dragon Majesty's code ("DM 7/70", "[DM]"), and never on a title that names that set. */
function saysDM(title: string, names: readonly string[]): boolean {
    if ([title, ...names].some(text => /\bdragon\s+majesty\b/i.test(text))) return false;
    return [...title.matchAll(/(?<![\w[&'])DM(?![\w\]&'])/g)].some(({ index }) =>
        !/\b(?:please|pls|plz|or|via|by|send|my|a|just|to|for|in)\s*$/i.test(title.slice(0, index)) &&
        !/^(?:\s*[-:#|]*\s*\d|\s+(?:me|us|for|to|if|with|before|your|any|offers?|questions?)\b)/i.test(title.slice(index + 2)));
}

/** "EX-NM", "EX+/NM": between Excellent and Near Mint. Only where EX can't be the card's: its name is known and has no "ex", and a
 * slash, plus or closed dash ties the two together. "Charizard EX NM" is left as it was. */
function hedgesExcellent(title: string, names: readonly string[]): boolean {
    if (!names[0] || /(?<![a-z0-9])ex(?![a-z0-9])/i.test(names[0])) return false;
    return /(?<![\w-])ex(?:\+?\s*\/\s*|\+?-|\+\s*)(?:nm|near[\s-]?mint|mint)\b/i.test(withoutOwnNames(title, names));
}

/** The condition a title states in plain words. Hedges ("LP/NM") count as the lower one. `names`: the card's name and set. */
export function titleCondition(title: string, names: readonly string[] = []): ConditionCode | null {
    // A card's hit points ("120 HP", "HP 120") aren't its condition: removed first, so they can't hide a real "HP" or "heavily played".
    // Remove collector fractions first so "4/102 HP" doesn't turn into "102 HP".
    const t = withoutOwnNames(title, names).replace(/\b[a-z]*\d+[a-z]*\s*\/\s*[a-z]*\d+[a-z]*\b/gi, " ")
        .replace(/[_/|]/g, " ").replace(/\b\d{2,3}\s?hp\b|\bhp\s?\d{2,3}\b/gi, " ").replace(NOT_THE_CARD, " ");
    const found = new Set<ConditionCode>();
    if (DAMAGED.test(t) || saysDM(title, names)) found.add("DMG");
    if (/\b(?:hp|heavily[\s-]played|heavy play)\b/i.test(t)) found.add("HP");
    if (/\b(?:mp|moderately[\s-]played|moderate play|very good|vg)\b/i.test(t)) found.add("MP");
    if (/\b(?:lp|lightly[\s-]played|light play|excellent)\b/i.test(t) || hedgesExcellent(title, names)) found.add("LP");
    if (/\b(?:nm|near[\s-]?mint|mint)\b/i.test(t) && !/\bnm[\s-]?mt\b/i.test(t) && !FLAWED.test(t)) found.add("NM");
    for (const condition of ["DMG", "HP", "MP", "LP", "NM"] as ConditionCode[]) if (found.has(condition)) return condition;
    return null;
}

/** What one read of a title found. */
export interface TitleRead {
    condition: ConditionClass;
    /** How sure the read is of the condition, 0 to 1: a sale's weight in the value is multiplied by it. */
    confidence: number;
    graded: boolean;
    lot: boolean;
    altered: boolean;
    edition: "first-edition" | "shadowless" | "unlimited" | null;
}

export const READ_BATCH = 20;
const READ_VERSION = "v1";
/** Where each sale's read was saved before a card's reads shared one record. Still looked up, never written. */
const readKey = (id: number) => `value-title-read:${READ_VERSION}:${id}`;
const cardKey = (cardId: number) => `value-title-reads:${READ_VERSION}:${cardId}`;
const limit = createLimiter(16);

const INSTRUCTIONS = `You read eBay sold-listing titles for single English Pokemon cards and say what each title tells about the card.
For each title return:
- condition: the raw card condition the title claims, on TCGplayer's scale. NM = near mint, mint, pack fresh, gem (when not graded). LP = lightly played, excellent, EX condition, light wear, minor whitening. MP = moderately played, very good, VG, played, noticeable wear. HP = heavily played, good, heavy wear. DMG = damaged, creased, bent, torn, water damage, poor. "unknown" when the title says nothing about condition. Card names like "Charizard ex", "EX" cards, "GX", "HP 120" are not conditions. Never guess from price or rarity.
- confidence: 0 to 1, how clearly the title states that condition (1 for a plain word like "Lightly Played", 0.6 for a loose hint like "clean" or "great shape", 0 for unknown).
- graded: true only when the title describes a graded or slabbed card (PSA, BGS, CGC, SGC, TAG, ACE or another grader with a grade, "graded", "slab").
- lot: true when the sale is several cards, a bundle or a playset.
- altered: true for proxies, customs, fakes, signed or autographed cards, trimmed or altered cards.
- edition: "first-edition" when the title says 1st Edition in any wording (1st ed, first ed, 1st ed. stamp), "shadowless" when it says shadowless or no shadow, "unlimited" when it says unlimited, otherwise "unstated".
Return one entry per title, with the same id.`;
const SCHEMA = {
    type: "object", additionalProperties: false, required: ["sales"],
    properties: { sales: { type: "array", items: { type: "object", additionalProperties: false, required: ["id", "condition", "confidence", "graded", "lot", "altered", "edition"],
        properties: { id: { type: "string" }, condition: { type: "string", enum: ["NM", "LP", "MP", "HP", "DMG", "unknown"] }, confidence: { type: "number" },
            graded: { type: "boolean" }, lot: { type: "boolean" }, altered: { type: "boolean" }, edition: { type: "string", enum: ["first-edition", "shadowless", "unlimited", "unstated"] } } } } },
};

function parseRead(value: unknown): TitleRead | null {
    if (!value || typeof value !== "object") return null;
    const item = value as Record<string, unknown>;
    if (!["NM", "LP", "MP", "HP", "DMG", "unknown"].includes(item.condition as string) || typeof item.confidence !== "number" ||
        typeof item.graded !== "boolean" || typeof item.lot !== "boolean" || typeof item.altered !== "boolean") return null;
    const edition = ["first-edition", "shadowless", "unlimited"].includes(item.edition as string) ? item.edition as TitleRead["edition"] : null;
    const confidence = Math.min(1, Math.max(0, item.confidence));
    return { condition: item.condition as ConditionClass, confidence: item.condition === "unknown" ? 0 : confidence, graded: item.graded, lot: item.lot, altered: item.altered, edition };
}

type Ask = (titles: { id: string; title: string }[], signal?: AbortSignal) => Promise<unknown>;
const askModel: Ask = (titles, signal) => runSaleTitleRead({ instructions: INSTRUCTIONS, schema: SCHEMA, schemaName: "sale_title_reads_v1",
    prompt: JSON.stringify({ titles }) }, signal);

/** A saved read; `mirrored` once the database has it (missing on reads saved before there was one). */
type SavedRead = TitleRead & { mirrored?: boolean };
type CardReads = Record<string, SavedRead>;
/** `fresh`: these sales were bought just now, so no read of them can be in the old one-file-per-sale place. */
export interface TitleCard { cardId: number; fresh?: boolean }
/** Reads of the given sales' titles: this machine's saved ones first, then the database (a read made elsewhere), and only then
 * the model, in batches each tried twice; a new read is kept in both. A sale left unread isn't counted (service.ts).
 * A card's reads are one record: on the hosted app's shared drive, a file per sale cost seconds of a first lookup. */
export function createTitleReader({ ask = askModel, load = (cardId: number) => readCache<CardReads>(cardKey(cardId), Infinity), save = (cardId: number, reads: CardReads) => writeCache(cardKey(cardId), reads),
    read = (keys: string[]) => readCacheMany<SavedRead>(keys, Infinity),
    recall = savedTitleReads, keep = (id: number, value: TitleRead) => keepTitleRead(id, `title-read-${READ_VERSION}`, value) } = {}) {
    const locked = createKeyedLock();
    const add = (cardId: number, reads: ReadonlyMap<number, SavedRead>) => locked(String(cardId), async () => save(cardId, { ...await load(cardId), ...Object.fromEntries(reads) }));
    /** Saves new reads, then sends the database the ones it hasn't taken and marks those; until then they're sent again next time.
     * In the background: the answer already has them, and a paid answer is saved by its own request first (ai/text.ts). */
    function persist(cardId: number, learned: ReadonlyMap<number, SavedRead>, pending: ReadonlyMap<number, TitleRead>) {
        if (!learned.size && !pending.size) return;
        void trackSharedWork((async () => {
            if (learned.size) await add(cardId, learned);
            const taken = new Map<number, SavedRead>();
            await Promise.all([...pending].map(async ([id, value]) => { if (await keep(id, value)) taken.set(id, { ...value, mirrored: true }); }));
            if (taken.size) await add(cardId, taken);
        })().catch(error => console.error("Sale title reads could not be saved:", error instanceof Error ? error.message : error)));
    }
    return async function readTitles(sales: readonly { id: number; title: string }[], signal: AbortSignal | undefined, { cardId, fresh = false }: TitleCard): Promise<{ reads: Map<number, TitleRead>; failed: boolean }> {
        const reads = new Map<number, TitleRead>(), learned = new Map<number, SavedRead>(), pending = new Map<number, TitleRead>();
        const unique = [...new Map(sales.map(sale => [sale.id, sale])).values()];
        if (!unique.length) return { reads, failed: false };
        const missing = () => unique.filter(sale => !reads.has(sale.id));
        const take = (id: number, value: unknown, isNew: boolean, mirrored = (value as SavedRead | null)?.mirrored === true) => {
            const known = parseRead(value);
            if (!known) return;
            reads.set(id, known);
            if (isNew) learned.set(id, mirrored ? { ...known, mirrored } : known);
            if (!mirrored) pending.set(id, known);
        };
        // Behind any save still running for this card, so a read just paid for is always seen.
        const saved = await locked(String(cardId), () => load(cardId));
        for (const sale of unique) take(sale.id, saved?.[sale.id], false);
        if (!fresh && missing().length) {
            const older = missing(), found = await read(older.map(sale => readKey(sale.id)));
            older.forEach((sale, index) => take(sale.id, found[index], true));
        }
        for (const [id, value] of await recall(missing().map(sale => sale.id))) take(id, value, true, true);
        const unread = missing();
        let failed = false;
        const batches: (typeof unread)[] = [];
        for (let index = 0; index < unread.length; index += READ_BATCH) batches.push(unread.slice(index, index + READ_BATCH));
        const outcomes = await Promise.allSettled(batches.map(batch => limit(async () => {
            if (failed) return;
            try {
                const titles = batch.map(sale => ({ id: String(sale.id), title: sale.title }));
                const answer = await ask(titles, signal).catch(error => { if (signal?.aborted) throw error; return ask(titles, signal); }) as { sales?: unknown[] };
                for (const entry of Array.isArray(answer?.sales) ? answer.sales : []) {
                    const id = Number((entry as { id?: unknown })?.id);
                    if (batch.some(sale => sale.id === id)) take(id, entry, true, false);
                }
            } catch (error) {
                if (signal?.aborted) throw error;
                failed = true;
                console.error("Sale title read failed:", error instanceof Error ? error.message : error);
            }
        })));
        persist(cardId, learned, pending);
        const stopped = outcomes.find(outcome => outcome.status === "rejected");
        if (stopped) throw stopped.reason;
        return { reads, failed };
    };
}

export const readTitles = createTitleReader();
