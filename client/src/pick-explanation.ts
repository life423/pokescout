import type { SearchListing } from "../../shared/card-search.ts";
import type { DealRecommendation } from "../../shared/deals.ts";
import type { ListingReview } from "../../shared/listing-review.ts";

/** One copy in a pick's side-by-side: the pick itself, the cheapest copy that passed every check, or the next-best pick. */
export interface ComparedCopy {
    id: string;
    role: "pick" | "cheapest" | "best" | "next";
    label: string;
    /** "AI est. PSA 7" for a raw copy, "PSA 9" for a slab label. */
    grade: string | null;
    condition: string | null;
    total: number | null;
    image: string | null;
    url: string | null;
    /** True when this pick is also the cheapest copy that passed. */
    cheapest?: boolean;
}
export interface PickExplanation {
    /** "Best value of 412 copies checked": the card's headline. */
    headline: string;
    /** The headline with this pick's grade and delivered price, for one sentence read aloud. */
    verdict: string;
    /** Every copy whose photos were checked as the user's card; the verdict counts the whole search. */
    checked: number;
    /** Copies that passed every check and were compared on quality for the money. */
    compared: number;
    copies: ComparedCopy[];
    notes: string[];
}

type PickInput = { listing: SearchListing } & Pick<DealRecommendation, "alternative">;

const RANK = ["Best value", "Second-best value", "Third-best value", "Fourth-best value", "Fifth-best value"];
const GRADED_RANK: Record<NonNullable<DealRecommendation["alternative"]>, string> = {
    next: "Next-best value", third: "Third-best value", tie: "Tied for best value", "tie-second": "Tied for second-best value",
};
const dollars = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
const conditionName = (value: string | null | undefined) => value ? value.replace(/-/g, " ").replace(/^./, letter => letter.toUpperCase()) : null;

function gradeOf(review: ListingReview | undefined): string | null {
    if (!review) return null;
    if (review.slabLabel) return `${review.slabLabel.grader} ${review.slabLabel.grade}`;
    const grade = review.conditionAssessment?.grade;
    if (typeof grade !== "number") return null;
    return Object.hasOwn(review.conditionAssessment ?? {}, "cgcGrade") ? `AI est. PSA ${grade}` : `AI est. grade ${grade}`;
}
/** The full verdict phrase, spelled out for the one line people read first. */
function verdictGrade(review: ListingReview | undefined): string | null {
    if (!review) return null;
    if (review.slabLabel) return `${review.slabLabel.grader} ${review.slabLabel.grade} label`;
    const grade = review.conditionAssessment?.grade;
    if (typeof grade !== "number") return null;
    const label = Object.hasOwn(review.conditionAssessment ?? {}, "cgcGrade") ? `AI estimated PSA ${grade}` : `AI estimated grade ${grade}`;
    const condition = conditionName(review.conditionAssessment?.condition)?.toLowerCase();
    return condition ? `${label}, ${condition}` : label;
}

/** Short condition notes from the photo assessment summary: one clause per bullet, at most three. */
export function conditionNotes(review: ListingReview | undefined): string[] {
    const assessment = review?.slabLabel ? undefined : review?.conditionAssessment;
    if (!assessment?.summary) return [];
    const clauses = assessment.summary.split(/(?<=[.!?])\s+|;\s*/).map(text => text.trim().replace(/[.!?]+$/, "")).filter(Boolean)
        .map(text => text[0]!.toUpperCase() + text.slice(1));
    const notes = [...new Set(clauses)].slice(0, 3);
    if (assessment.confidence === "low") notes.push("Assessment confidence is low");
    return notes;
}

function copyOf(listing: SearchListing, review: ListingReview | undefined, role: ComparedCopy["role"], label: string): ComparedCopy {
    return { id: listing.id, role, label, grade: gradeOf(review), condition: review?.slabLabel ? null : conditionName(review?.conditionAssessment?.condition),
        total: listing.total, image: listing.image, url: listing.url };
}

/**
 * Builds each pick's "Why this pick" from the finished comparison: a verdict that counts the whole
 * search, then this pick beside the cheapest copy that passed every check and the next-best pick.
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
        const lowest = Math.min(...priced.map(row => row.total!));
        const cheapest = listing.total <= lowest ? listing
            : priced.filter(row => row.total === lowest).sort((a, b) => a.id.localeCompare(b.id))[0];
        const rank = graded && pick.alternative ? GRADED_RANK[pick.alternative] : RANK[index] ?? "Good value";
        const count = Math.max(checked, compared);
        const copies: ComparedCopy[] = [{ ...copyOf(listing, review, "pick", "This pick"), ...(cheapest === listing && compared > 1 && { cheapest: true }) }];
        if (cheapest && cheapest !== listing) copies.push(copyOf(cheapest, reviews[cheapest.id]?.result, "cheapest", "Cheapest that passed"));
        const other = index === 0 ? picks[1]?.listing : picks[0]?.listing;
        if (other && other.id !== listing.id && other.id !== cheapest?.id)
            copies.push(copyOf(other, reviews[other.id]?.result, index === 0 ? "next" : "best", index === 0 ? "Next best" : "Best value"));
        const headline = `${rank} of ${count.toLocaleString("en-US")} ${count === 1 ? "copy" : "copies"} checked`;
        explanations.set(listing.id, {
            headline, verdict: `${headline}: ${grade} for ${dollars(listing.total)} delivered`,
            checked: count, compared, copies, notes: conditionNotes(review),
        });
    });
    return explanations;
}
