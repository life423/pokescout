import type { SearchListing } from "../../../../shared/card-search.ts";
import type { DealRecommendation } from "../../../../shared/deals.ts";
import type { ListingReview } from "../../../../shared/listing-review.ts";
import { PHOTO_GRADES_SHOWN } from "../../../../shared/photo-grades.ts";
import { conditionGap } from "./runner-up.ts";

export interface PickExplanation {
    /** "Best value of 412 copies checked": the card's headline. */
    headline: string;
    /** The headline with this pick's grade and delivered price, for one sentence read aloud. */
    verdict: string;
    /** Every copy whose photos were checked as the user's card; the verdict counts the whole search. */
    checked: number;
    /** Copies that passed every check and were compared on quality for the money. */
    compared: number;
    /** "Why this pick" on the best pick: only what makes it the better buy. Its wear and warnings wait in the opened listing. */
    reasons: string[];
}

type Reviews = Record<string, { result?: ListingReview } | undefined>;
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
    if (!PHOTO_GRADES_SHOWN) return condition ?? "checked in its photos";
    return condition ? `${label}, ${condition}` : label;
}

const photoGrade = (review: ListingReview | undefined) => review?.slabLabel ? null : review?.conditionAssessment?.grade ?? null;

/** What makes an ungraded pick the better buy among the copies compared: true points only, and none when there are none. */
function pickReasons(pick: SearchListing, compared: SearchListing[], reviews: Reviews): string[] {
    const grade = photoGrade(reviews[pick.id]?.result);
    if (grade === null || pick.total === null) return [];
    const total = pick.total;
    const shown = (id: string) => reviews[id]?.result?.conditionAssessment?.condition;
    const others = compared.filter(listing => listing.id !== pick.id).map(listing => ({ total: listing.total!, grade: photoGrade(reviews[listing.id]?.result) ?? 0,
        worse: !shown(listing.id) || conditionGap(shown(pick.id), shown(listing.id)) < 0, better: conditionGap(shown(pick.id), shown(listing.id)) > 0 }));
    if (!others.length) return ["The only copy that passed every check"];
    const reasons: string[] = [];
    if (others.every(other => total <= other.total)) reasons.push("Cheapest of these copies with shipping");
    // Two copies can carry the same condition on screen and still differ in wear, so "condition" is only said when the words differ.
    else if (others.every(other => total <= other.total || other.worse)) reasons.push("Cheapest in this condition or better");
    else if (others.every(other => total <= other.total || other.grade < grade)) reasons.push("The copies that cost less have more wear");
    // A seller's own words can lower what this card shows below a copy with more wear, and then neither is claimed.
    if (others.every(other => other.grade < grade && !other.better)) reasons.push(others.every(other => other.worse) ? "Best condition of these copies" : "Least wear of these copies");
    return reasons;
}

/**
 * Explains each pick from the finished comparison: a verdict that counts the whole search, and
 * for the best one the reasons to buy it. It never shows other listings beside the pick.
 * Only call it once the search is finished; before then nothing may be called best or a deal.
 */
export function explainPicks(picks: PickInput[], pool: SearchListing[], reviews: Reviews, checked: number): Map<string, PickExplanation> {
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
            checked: count, compared, reasons: index ? [] : pickReasons(listing, priced, reviews),
        });
    });
    return explanations;
}
