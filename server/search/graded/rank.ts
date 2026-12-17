import { GRADED_PICK_LIMIT, leadingGradedOffers, type DealRecommendation } from "../../../shared/deals.ts";
import type { ListingReview } from "../../../shared/listing-review.ts";
import { cents } from "../../../shared/money.ts";

const dollars = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
const total = (review: ListingReview) => cents(review.refreshedTerms!.total!);

/** The caller restricts every offer to the same search, exact set, number, grader and grade.
 * Keep edition and finish separate even for an unrestricted search. */
export function rankSlabs(reviews: ListingReview[]): DealRecommendation[] {
    const group = leadingGradedOffers(reviews);
    const [best, next] = group;
    if (!best) return [];
    const { grader, grade } = best.slabLabel!;
    const difference = next ? total(next) - total(best) : null;
    const reason = difference === null ? `Only matching ${grader} ${grade} with a current shipping quote. No second offer to compare.`
        : difference === 0 ? `Tied for the lowest total among ${group.length} matching ${grader} ${grade} copies.`
        : `Lowest of ${group.length} matching ${grader} ${grade} copies. With shipping, it costs ${dollars(difference / 100)} less than the next one.`;
    const picks: DealRecommendation[] = [{ listingId: best.listingId, label: "best-overall",
        reason, total: best.refreshedTerms!.total!, sourceFingerprint: best.sourceFingerprint! }];
    const tiedSecond = next && group[2] && total(next) === total(group[2]);
    for (const copy of group.slice(1, GRADED_PICK_LIMIT)) {
        const extra = total(copy) - total(best);
        picks.push({ listingId: copy.listingId, label: "good-deal",
            alternative: !extra ? "tie" : tiedSecond ? "tie-second" : copy === next ? "next" : "third",
            reason: extra ? `Same printing and ${grader} ${grade} grade. Costs ${dollars(extra / 100)} more than the best deal with shipping.`
                : `Same printing, ${grader} ${grade} grade and delivered price.`,
            total: copy.refreshedTerms!.total!, sourceFingerprint: copy.sourceFingerprint! });
    }
    return picks;
}
