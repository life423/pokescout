import type { SearchListing } from "../../../../shared/card-search.ts";
import type { DealRecommendation } from "../../../../shared/deals.ts";
import type { ListingReview } from "../../../../shared/listing-review.ts";

export interface PickExplanation {
    /** "Best value of 412 copies checked": the card's headline. */
    headline: string;
    /** The headline with this pick's grade and delivered price, for one sentence read aloud. */
    verdict: string;
    /** Every copy whose photos were checked as the user's card; the verdict counts the whole search. */
    checked: number;
    /** Copies that passed every check and were compared on quality for the money. */
    compared: number;
    /** Up to three plain points about this copy alone: no other listings, counts or hedges. */
    notes: string[];
}

type PickInput = { listing: SearchListing } & Pick<DealRecommendation, "alternative">;

const RANK = ["Best value", "Second-best value", "Third-best value", "Fourth-best value", "Fifth-best value"];
const GRADED_RANK: Record<NonNullable<DealRecommendation["alternative"]>, string> = {
    next: "Next-best value", third: "Third-best value", tie: "Tied for best value", "tie-second": "Tied for second-best value",
};
const dollars = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
const conditionName = (value: string | null | undefined) => value ? value.replace(/-/g, " ").replace(/^./, letter => letter.toUpperCase()) : null;

/** The full verdict phrase, spelled out for the one line people read first. */
function verdictGrade(review: ListingReview | undefined): string | null {
    if (!review) return null;
    if (review.slabLabel) return `${review.slabLabel.grader} ${review.slabLabel.grade} label`;
    const grade = review.conditionAssessment?.grade;
    if (typeof grade !== "number") return null;
    const label = Object.hasOwn(review.conditionAssessment ?? {}, "cgcGrade") ? `our photo grade PSA ${grade}` : `our photo grade ${grade}/10`;
    const condition = conditionName(review.conditionAssessment?.condition)?.toLowerCase();
    return condition ? `${label}, ${condition}` : label;
}

/** Photo limits and hedges are for us, not the buyer: "Why this pick" never shows them. */
const HEDGE = /glare|reflection|obscur|hidden|unclear|partly|not visible|limit|confiden|uncertain|\bmay\b|\bmight\b|possibl|cannot|can't|could not/i;

/** Short condition notes from the photo assessment summary: one plain clause per bullet, at most three. */
export function conditionNotes(review: ListingReview | undefined): string[] {
    const assessment = review?.slabLabel ? undefined : review?.conditionAssessment;
    if (!assessment?.summary) return [];
    const clauses = assessment.summary.split(/(?<=[.!?])\s+|;\s*/).map(text => text.trim().replace(/[.!?]+$/, "")).filter(Boolean)
        .map(text => text[0]!.toUpperCase() + text.slice(1));
    return [...new Set(clauses)].filter(text => !HEDGE.test(text)).slice(0, 3);
}

/**
 * Builds each pick's "Why this pick" from the finished comparison: a verdict that counts the whole
 * search and plain notes about this copy. It never shows other listings beside the pick.
 * Only call it once the search is finished; before then nothing may be called best or a deal.
 */
export function explainPicks(picks: PickInput[], pool: SearchListing[], reviews: Record<string, { result?: ListingReview } | undefined>, checked: number): Map<string, PickExplanation> {
    const explanations = new Map<string, PickExplanation>();
    const priced = [...new Map([...pool, ...picks.map(pick => pick.listing)].map(listing => [listing.id, listing])).values()]
        .filter(listing => listing.total !== null && Number.isFinite(listing.total));
    const compared = priced.length;
    const graded = picks.some(pick => reviews[pick.listing.id]?.result?.slabLabel);
    picks.forEach((pick, index) => {
        const listing = pick.listing, review = reviews[listing.id]?.result;
        const grade = verdictGrade(review);
        if (!grade || listing.total === null) return;
        const rank = graded && pick.alternative ? GRADED_RANK[pick.alternative] : RANK[index] ?? "Good value";
        const count = Math.max(checked, compared);
        const headline = `${rank} of ${count.toLocaleString("en-US")} ${count === 1 ? "copy" : "copies"} checked`;
        explanations.set(listing.id, {
            headline, verdict: `${headline}: ${grade} for ${dollars(listing.total)} delivered`,
            checked: count, compared, notes: conditionNotes(review),
        });
    });
    return explanations;
}
