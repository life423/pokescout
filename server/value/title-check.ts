import { createHash } from "node:crypto";
import { readCache, writeCache } from "../lib/cache.ts";
import { runSaleTitleCheck } from "../ai/text.ts";
import { targetLabel, type CardPrinting, type SoldSale, type ValueTarget } from "../../shared/market-value.ts";
import { CONDITION_CODES, type ConditionCode } from "../../shared/photo-grade.ts";
import type { TitleVerdict } from "./clean.ts";

// A small model reads the sale titles the rules let through and flags what keywords miss: a
// different card or set, proxies and reprints, hidden lots, raw cards sold as "PSA 10 quality".
// It also reads the condition a raw title states. Titles only, never photos. Each title's
// answer is saved, so a card's sales are read once.

const VERSION = "value-title:v2";
const MAX_TITLES = 60;
const REASONS = ["different-card", "lot", "proxy-or-reprint", "graded-claim", "not-the-card-alone", "other"] as const;
const REASON_TEXT: Record<typeof REASONS[number], string> = {
    "different-card": "Title describes a different card or set", lot: "Title describes more than one card", "proxy-or-reprint": "Title describes a proxy, custom or reprint",
    "graded-claim": "Raw card sold on a grading claim", "not-the-card-alone": "Sold with something else", other: "Title doesn't fit this card",
};

type Run = (request: { prompt: string; instructions: string; schema: Record<string, unknown>; schemaName: string }, signal?: AbortSignal) => Promise<unknown>;

function key(sale: SoldSale, printing: CardPrinting, target: ValueTarget) {
    const scope = [printing.catalogId, printing.variant.toLowerCase(), target.kind === "raw" ? "raw" : `${target.grader}:${target.grade}:${target.qualifier ?? ""}`, sale.title];
    return `${VERSION}:${createHash("sha256").update(JSON.stringify(scope)).digest("hex")}`;
}

const SCHEMA = {
    type: "object", additionalProperties: false, required: ["verdicts"],
    properties: { verdicts: { type: "array", items: { type: "object", additionalProperties: false, required: ["index", "keep", "reason", "condition"], properties: {
        index: { type: "integer" },
        keep: { type: "boolean" },
        reason: { type: ["string", "null"], enum: [...REASONS, null] },
        condition: { type: ["string", "null"], enum: [...CONDITION_CODES, null] },
    } } } },
};

export function titleCheckRequest(titles: string[], printing: CardPrinting, target: ValueTarget) {
    const card = `${printing.name} ${printing.number}, ${printing.set}${printing.edition && printing.edition !== "unlimited" ? ` (${printing.edition.replace("-", " ")})` : ""}, ${printing.variant}, English`;
    const instructions = [
        "You check eBay sold-listing titles for one Pokemon card so that only sales of that exact card price it.",
        `The card: ${card}. The sales are ${target.kind === "raw" ? "ungraded (raw) copies" : `${targetLabel(target)} slabs`}.`,
        "For each title answer keep=false only when the title clearly shows the sale is not one copy of this card:",
        "different-card (another card, set, edition, finish or language), lot (several cards), proxy-or-reprint (proxy, custom, fan art, reprint, fake),",
        target.kind === "raw" ? "graded-claim (a raw card sold on a claim like 'PSA 10 quality' or 'gem mint ready'), " : "",
        "not-the-card-alone (sold with a pack, binder, sleeve lot or other cards), other.",
        "Ordinary seller words (vintage, WOTC, rare, holo, 1999, near mint, look, clean) are not reasons to drop. When unsure, keep=true and reason=null.",
        target.kind === "raw" ? "condition: the condition the title states, NM, LP, MP, HP or DMG (creased, bent or water damage is DMG); null when it states none. 'LP/NM' is LP. 'Mint' alone is NM. 'HP' next to a number (120 HP, HP120) is hit points, not a condition."
            : "condition: always null.",
        "Return one verdict per title, using its index.",
    ].filter(Boolean).join("\n");
    return { instructions, schema: SCHEMA, schemaName: "sale_title_check_v1", prompt: JSON.stringify({ titles: titles.map((title, index) => ({ index, title })) }) };
}

export function parseTitleVerdicts(output: unknown, count: number): (TitleVerdict | null)[] {
    const answer: (TitleVerdict | null)[] = Array(count).fill(null);
    const rows = (output as { verdicts?: unknown })?.verdicts;
    if (!Array.isArray(rows)) return answer;
    for (const row of rows as Record<string, unknown>[]) {
        if (!row || !Number.isInteger(row.index) || (row.index as number) < 0 || (row.index as number) >= count || typeof row.keep !== "boolean") continue;
        const reason = REASONS.includes(row.reason as typeof REASONS[number]) ? row.reason as typeof REASONS[number] : null;
        const condition = CONDITION_CODES.includes(row.condition as ConditionCode) ? row.condition as ConditionCode : null;
        answer[row.index as number] = { keep: row.keep || !reason ? row.keep : false, reason: row.keep ? null : REASON_TEXT[reason ?? "other"], condition };
    }
    return answer;
}

/** Saved verdicts for these sales, asking the model only about titles it hasn't seen. A failed check returns what was saved. */
export async function checkTitles(sales: readonly SoldSale[], printing: CardPrinting, target: ValueTarget, signal?: AbortSignal,
    run: Run = runSaleTitleCheck): Promise<{ verdicts: Map<number, TitleVerdict>; complete: boolean }> {
    const verdicts = new Map<number, TitleVerdict>(), missing: SoldSale[] = [];
    for (const sale of sales) {
        const saved = await readCache<TitleVerdict>(key(sale, printing, target), Infinity);
        if (saved && typeof saved.keep === "boolean") verdicts.set(sale.id, saved); else missing.push(sale);
    }
    const titles = [...new Set(missing.map(sale => sale.title))].slice(0, MAX_TITLES);
    if (!titles.length) return { verdicts, complete: missing.length === 0 };
    try {
        const parsed = parseTitleVerdicts(await run(titleCheckRequest(titles, printing, target), signal), titles.length);
        for (const sale of missing) {
            const verdict = parsed[titles.indexOf(sale.title)];
            if (!verdict) continue;
            verdicts.set(sale.id, verdict);
            await writeCache(key(sale, printing, target), verdict);
        }
        return { verdicts, complete: missing.every(sale => verdicts.has(sale.id)) };
    } catch (error) {
        signal?.throwIfAborted();
        return { verdicts, complete: false };
    }
}
