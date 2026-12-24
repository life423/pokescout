import { CONDITION_CODES, CONDITION_NAMES, type ConditionCode } from "../photo-grade.ts";
import type { ShopCardCondition, ValueBand } from "./contracts.ts";

// Condition bands for shop math. A raw card's scan can return a range when one
// photo can't tell two neighbouring grades apart; a slab's grade comes from its
// label and is exact. Doubt always prices at the worse end.

export const GRADERS = ["PSA", "CGC", "BGS", "SGC"] as const;

/** How sure the shop card's condition is, which sets the condition part of the opening discount. */
export type ConditionDoubt = "none" | "one-photo" | "range";

const rank = (condition: ConditionCode): number => CONDITION_CODES.indexOf(condition);

/** "10.0" and "10" are the same grade; "9.5" stays its own band. */
export function normalizeGrade(grade: string): string {
    const text = grade.trim();
    return /^\d+(\.\d+)?$/.test(text) ? String(Number(text)) : text.toUpperCase();
}

export function assertBand(band: ValueBand): void {
    if (band.kind === "raw") {
        if (band.condition !== "any" && rank(band.condition) < 0) throw new RangeError(`unknown raw condition ${String(band.condition)}`);
    } else if (!GRADERS.includes(band.grader) || normalizeGrade(band.grade) === "") {
        throw new RangeError(`unknown slab ${String(band.grader)} ${String(band.grade)}`);
    }
}

export function sameBand(a: ValueBand, b: ValueBand): boolean {
    if (a.kind === "raw" && b.kind === "raw") return a.condition === b.condition;
    if (a.kind === "graded" && b.kind === "graded") return a.grader === b.grader && normalizeGrade(a.grade) === normalizeGrade(b.grade);
    return false;
}

/** NM, Any or PSA 8: the short label used in every sentence. */
export function bandLabel(band: ValueBand): string {
    if (band.kind === "graded") return `${band.grader} ${normalizeGrade(band.grade)}`;
    return band.condition === "any" ? "Any condition" : band.condition;
}

/** Near Mint, Any condition or PSA 8: the long label for a heading. */
export function bandName(band: ValueBand): string {
    if (band.kind === "graded") return bandLabel(band);
    return band.condition === "any" ? "Any condition" : CONDITION_NAMES[band.condition];
}

/** A scan range in best-to-worst order, whichever order it arrived in. */
export function orderedRange(range: [ConditionCode, ConditionCode]): [ConditionCode, ConditionCode] {
    if (rank(range[0]) < 0 || rank(range[1]) < 0) throw new RangeError(`unknown condition range ${range.join("–")}`);
    return rank(range[0]) <= rank(range[1]) ? [range[0], range[1]] : [range[1], range[0]];
}

/** The band to start on after a scan: the worse end of the range, so doubt never raises the price. */
export function defaultBand(range: [ConditionCode, ConditionCode]): ValueBand {
    return { kind: "raw", condition: orderedRange(range)[1] };
}

/** How sure the shop card's condition is, and the plain note that explains it. */
export function conditionDoubt(card: ShopCardCondition): { doubt: ConditionDoubt; note: string | null } {
    assertBand(card.band);
    if (card.band.kind === "graded" || card.source !== "photo") return { doubt: "none", note: null };
    if (card.band.condition === "any") return { doubt: "range", note: "Priced across every condition. Pick one for a sharper offer." };
    if (card.range) {
        const [best, worst] = orderedRange(card.range);
        const priced = card.band.condition;
        // Only a band inside the range is in doubt; the note depends on which end is priced.
        if (best !== worst && priced === worst) {
            return { doubt: "range", note: `Priced as ${CONDITION_NAMES[priced]} until you check the corners. Tap ${best} if they are clean.` };
        }
        if (best !== worst && priced === best) {
            return { doubt: "range", note: `Priced as ${CONDITION_NAMES[priced]}. The photo could also be ${CONDITION_NAMES[worst]}, so check the corners before you pay.` };
        }
        if (best !== worst && rank(priced) > rank(best) && rank(priced) < rank(worst)) {
            return { doubt: "range", note: `Priced as ${CONDITION_NAMES[priced]}. The photo could be anything from ${CONDITION_NAMES[best]} to ${CONDITION_NAMES[worst]}, so check the corners before you pay.` };
        }
    }
    return { doubt: "one-photo", note: "Check the back corners in person before you pay: one photo hides small wear." };
}

/** One line saying where the condition came from, for under the card name. */
export function conditionSourceLine(card: ShopCardCondition): string {
    if (card.band.kind === "graded") return `${bandLabel(card.band)}, read from the slab label`;
    if (card.source === "user") return `${bandName(card.band)}, chosen by you`;
    if (card.range) {
        const [best, worst] = orderedRange(card.range);
        if (best !== worst) return `${CONDITION_NAMES[best]} or ${CONDITION_NAMES[worst]}, read from your photo`;
    }
    return `${bandName(card.band)}, read from your photo`;
}
