import { GRADED_PICK_LIMIT, leadingGradedOffers, type DealRecommendation } from "../../../shared/deals.ts";
import type { ListingReview } from "../../../shared/listing-review.ts";
import { cents } from "../../../shared/money.ts";

const dollars = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
const total = (review: ListingReview) => cents(review.refreshedTerms!.total!);

/** What PSA charges to put a card in a new case (2026 list price, before postage). A clean case is never worth more than replacing a marked one. */
const NEW_CASE_CENTS = 2500;
/** Two prices closer than this slab's own sales usually land from their middle are about the same price. No sales, no allowance. */
export function aboutSamePrice(sales: { price: number }[], median: number): number {
    const misses = sales.map(sale => Math.abs(cents(sale.price) - cents(median))).sort((a, b) => a - b);
    return Math.min(NEW_CASE_CENTS, misses[Math.floor((misses.length - 1) / 2)] ?? 0);
}

/** The caller restricts every offer to the same search, exact set, number, grader and grade.
 * Keep edition and finish separate even for an unrestricted search.
 * A pick with a clean case goes ahead of a cheaper scratched one only within `sameWithin` cents. */
export function rankSlabs(reviews: ListingReview[], sameWithin = 0): DealRecommendation[] {
    const byPrice = leadingGradedOffers(reviews), marked = (copy: ListingReview) => Boolean(copy.slabLabel!.holderWarning);
    const clean = byPrice[0] && marked(byPrice[0]) ? byPrice.slice(1, GRADED_PICK_LIMIT).find(copy => !marked(copy) && total(copy) - total(byPrice[0]!) <= sameWithin) : undefined;
    const group = clean ? [clean, ...byPrice.filter(copy => copy !== clean)] : byPrice;
    const [best, next] = group;
    if (!best) return [];
    const { grader, grade } = best.slabLabel!;
    const difference = next ? total(next) - total(best) : null;
    const reason = difference === null ? `Only matching ${grader} ${grade} with a current shipping quote. No second offer to compare.`
        : difference < 0 ? `Clean case for ${dollars(-difference / 100)} more than the lowest of ${group.length} matching ${grader} ${grade} copies, whose case is scratched.`
        : difference === 0 ? `Tied for the lowest total among ${group.length} matching ${grader} ${grade} copies.`
        : `Lowest of ${group.length} matching ${grader} ${grade} copies. With shipping, it costs ${dollars(difference / 100)} less than the next one.`;
    const picks: DealRecommendation[] = [{ listingId: best.listingId, label: "best-overall",
        reason, total: best.refreshedTerms!.total!, sourceFingerprint: best.sourceFingerprint! }];
    const tiedSecond = next && group[2] && total(next) === total(group[2]);
    for (const copy of group.slice(1, GRADED_PICK_LIMIT)) {
        const extra = total(copy) - total(best);
        picks.push({ listingId: copy.listingId, label: "good-deal",
            alternative: !extra ? "tie" : tiedSecond ? "tie-second" : copy === next ? "next" : "third",
            reason: extra < 0 ? `Same printing and ${grader} ${grade} grade. Costs ${dollars(-extra / 100)} less than the best deal with shipping, but its case is scratched.`
                : extra ? `Same printing and ${grader} ${grade} grade. Costs ${dollars(extra / 100)} more than the best deal with shipping.`
                : `Same printing, ${grader} ${grade} grade and delivered price.`,
            total: copy.refreshedTerms!.total!, sourceFingerprint: copy.sourceFingerprint! });
    }
    return picks;
}
