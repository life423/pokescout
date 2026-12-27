import type { ListingReview } from "../../shared/listing-review.ts";

// The most a copy can be: the seller's own word limits what its photos leave possible.

export type Kind = "near-mint" | "lightly-played" | "moderately-played" | "heavily-played" | "damaged";
const KINDS: Kind[] = ["near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"];

/** The same chances for a copy that can be no better than `limit`: the ones above it move down to it. */
export function limited(each: readonly number[], limit: Kind | null): number[] {
    const cap = limit ? KINDS.indexOf(limit) : 0;
    return each.map((chance, index) => index < cap ? 0 : index === cap ? each.slice(0, cap + 1).reduce((sum, value) => sum + value, 0) : chance);
}

/** The seller's word where it holds the copy below what its photos earned. */
export function limitOf({ conditionAssessment: held, photoAssessment: photos }: Pick<ListingReview, "conditionAssessment" | "photoAssessment">): Kind | null {
    return !held || !photos || held.condition === photos.condition || !KINDS.includes(held.condition as Kind) ? null : held.condition as Kind;
}
