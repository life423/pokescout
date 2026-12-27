import type { AiCardCondition } from "./listing-review.ts";

// One rule for the condition of an ungraded copy, shared by every search. The photos decide, and the seller's word is the most a copy
// can be. eBay's condition box also settles a copy that the photos put on the line between two neighboring conditions, and nothing else.
// A PSA or CGC number has no part in it.

const BEST_FIRST = ["near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"] as const;
export type ConditionGroup = typeof BEST_FIRST[number];
/** Mint counts as near mint. */
export const conditionGroup = (condition: AiCardCondition): ConditionGroup => condition === "mint" ? "near-mint" : condition;
/** 0 for near mint, up to 4 for damaged. */
export const severity = (condition: AiCardCondition) => BEST_FIRST.indexOf(conditionGroup(condition));
export const worseThan = (a: AiCardCondition, b: AiCardCondition) => severity(a) > severity(b);

export interface ConditionFacts {
    /** What the photos show, confirmed damage included. Null when they show no condition. */
    photos: AiCardCondition | null;
    /** The neighboring condition the photos fit nearly as well. */
    closeTo?: AiCardCondition | null;
    /** What the seller chose in eBay's condition box. */
    box: AiCardCondition | null;
    /** The most the box and the title leave open. Null when they set no limit. */
    ceiling: ConditionGroup | null;
}
export function decideCondition({ photos, closeTo, box, ceiling }: ConditionFacts): AiCardCondition | null {
    if (!photos) return null;
    const onTheLine = closeTo && Math.abs(severity(closeTo) - severity(photos)) === 1;
    const settled = onTheLine && box && severity(box) === severity(closeTo) ? conditionGroup(closeTo) : photos;
    if (!ceiling) return settled;
    return settled === "mint" || worseThan(ceiling, settled) ? ceiling : settled;
}
