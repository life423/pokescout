import { readCacheMany, writeCache } from "../lib/cache.ts";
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
const FLAW_ADJECTIVE = String.raw`(?:(?:major|visible|big|bad|deep|heavy|obvious|noticeable|surface|corner|edge)\s+)?`;
const NOT_THE_CARD = new RegExp([
    String.raw`\b(?:no|not|non|never|zero|without|w\s?o|free (?:of|from))[\s-]+${FLAW_ADJECTIVE}${FLAW}\b(?:\s*(?:,|&|\+|\band\b|\bor\b|\bnor\b)?\s*${FLAW_ADJECTIVE}${FLAW}\b)*`,
    String.raw`\b${FLAW}[\s-]+free\b`,
    String.raw`\b${FLAW}\s+(?:sleeve|case|holder|slab|top\s?loader|packaging|box)\b`,
].join("|"), "gi");
const DAMAGED = new RegExp(String.raw`\b(?:${BROKEN}|poor)\b`, "i"), FLAWED = new RegExp(String.raw`\b(?:${MARKED})\b`, "i");

/** The condition a title states in plain words. Hedges ("LP/NM") count as the lower one. */
export function titleCondition(title: string): ConditionCode | null {
    // A card's hit points ("120 HP", "HP 120") aren't its condition: removed first, so they can't hide a real "HP" or "heavily played".
    // Remove collector fractions first so "4/102 HP" doesn't turn into "102 HP".
    const t = title.replace(/\b[a-z]*\d+[a-z]*\s*\/\s*[a-z]*\d+[a-z]*\b/gi, " ")
        .replace(/[_/|]/g, " ").replace(/\b\d{2,3}\s?hp\b|\bhp\s?\d{2,3}\b/gi, " ").replace(NOT_THE_CARD, " ");
    const found = new Set<ConditionCode>();
    if (DAMAGED.test(t)) found.add("DMG");
    if (/\b(?:hp|heavily[\s-]played|heavy play)\b/i.test(t)) found.add("HP");
    if (/\b(?:mp|moderately[\s-]played|moderate play|very good|vg)\b/i.test(t)) found.add("MP");
    if (/\b(?:lp|lightly[\s-]played|light play|excellent)\b/i.test(t)) found.add("LP");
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
const readKey = (id: number) => `value-title-read:${READ_VERSION}:${id}`;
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

/** Reads of the given sales' titles: this machine's cache first, then the database (a read made elsewhere), and only then the
 * model, in batches each tried twice; a new read is kept in both. A sale left unread isn't counted (service.ts). */
/** A saved read; `mirrored` once the database has it (missing on reads saved before there was one). */
type SavedRead = TitleRead & { mirrored?: boolean };
export function createTitleReader({ ask = askModel, read = (keys: string[]) => readCacheMany<SavedRead>(keys, Infinity), write = (key: string, value: SavedRead) => writeCache(key, value),
    recall = savedTitleReads, keep = (id: number, value: TitleRead) => keepTitleRead(id, `title-read-${READ_VERSION}`, value) } = {}) {
    /** Sends a read to the database in the background and marks it once taken; until then it stays unmarked and is sent again. */
    const mirror = (id: number, value: TitleRead) => { void keep(id, value).then(done => done ? write(readKey(id), { ...value, mirrored: true }) : undefined).catch(() => {}); };
    return async function readTitles(sales: readonly { id: number; title: string }[], signal?: AbortSignal): Promise<{ reads: Map<number, TitleRead>; failed: boolean }> {
        const reads = new Map<number, TitleRead>();
        const unique = sales.filter((sale, index) => sales.findIndex(other => other.id === sale.id) === index);
        const saved = unique.length ? await read(unique.map(sale => readKey(sale.id))) : [];
        unique.forEach((sale, index) => {
            const known = parseRead(saved[index]);
            if (!known) return;
            reads.set(sale.id, known);
            if ((saved[index] as SavedRead).mirrored !== true) mirror(sale.id, known);
        });
        const elsewhere = await recall(unique.filter(sale => !reads.has(sale.id)).map(sale => sale.id));
        for (const [id, value] of elsewhere) { const known = parseRead(value); if (known) { reads.set(id, known); await write(readKey(id), { ...known, mirrored: true }); } }
        const missing = unique.filter(sale => !reads.has(sale.id));
        let failed = false;
        const batches: (typeof missing)[] = [];
        for (let index = 0; index < missing.length; index += READ_BATCH) batches.push(missing.slice(index, index + READ_BATCH));
        await Promise.all(batches.map(batch => limit(async () => {
            if (failed) return;
            try {
                const titles = batch.map(sale => ({ id: String(sale.id), title: sale.title }));
                const answer = await ask(titles, signal).catch(error => { if (signal?.aborted) throw error; return ask(titles, signal); }) as { sales?: unknown[] };
                // Saved side by side: one at a time, each file on the shared drive adds to the wait.
                await Promise.all((Array.isArray(answer?.sales) ? answer.sales : []).map(async entry => {
                    const id = Number((entry as { id?: unknown })?.id), parsedRead = parseRead(entry);
                    if (!parsedRead || !batch.some(sale => sale.id === id)) return;
                    reads.set(id, parsedRead);
                    await write(readKey(id), parsedRead);
                    mirror(id, parsedRead);
                }));
            } catch (error) {
                if (signal?.aborted) throw error;
                failed = true;
                console.error("Sale title read failed:", error instanceof Error ? error.message : error);
            }
        })));
        return { reads, failed };
    };
}

export const readTitles = createTitleReader();
