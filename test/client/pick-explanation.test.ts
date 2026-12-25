import { test } from "node:test";
import assert from "node:assert/strict";
import { explainPicks, conditionNotes } from "../../client/src/components/find/pick-explanation.ts";
import type { SearchListing } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";

const listing = (id: string, total: number) => ({ id, total, image: `https://i.ebayimg.com/${id}.jpg`, url: `https://www.ebay.com/itm/${id}` }) as unknown as SearchListing;
const review = (grade: number, condition: string, summary = "Card appears clean.", confidence = "medium") =>
    ({ result: { conditionAssessment: { grade, cgcGrade: grade + .5, condition, summary, confidence, findings: [] } } as unknown as ListingReview });

test("the best pick counts the whole search and explains only itself, without hedges", () => {
    const pick = listing("a", 80), next = listing("b", 94.5), cheap = listing("c", 59.99);
    const reviews = { a: review(7, "near-mint", "No clear scratches or dents on the front; holo reflections limit fine surface inspection."), b: review(7, "near-mint"), c: review(6, "lightly-played") };
    const result = explainPicks([{ listing: pick }, { listing: next }], [pick, next, cheap], reviews, 412);
    const best = result.get("a")!;
    assert.equal(best.headline, "Best value of 412 copies checked");
    assert.equal(best.verdict, "Best value of 412 copies checked: our photo grade PSA 7, near mint for $80.00 delivered");
    assert.equal("copies" in best, false);
    assert.deepEqual(best.notes, ["No clear scratches or dents on the front"]);
    assert.equal(best.compared, 3);
    // The second pick is compared with the best pick, not called the best itself.
    const second = result.get("b")!;
    assert.equal(second.headline, "Second-best value of 412 copies checked");
});

test("graded picks read the label, and confidence never becomes a note", () => {
    const slab = { result: { slabLabel: { grader: "PSA", grade: "9", edition: "unlimited", finish: "holo" } } as unknown as ListingReview };
    const result = explainPicks([{ listing: listing("s", 300) }], [], { s: slab }, 20);
    assert.equal(result.get("s")!.verdict, "Best value of 20 copies checked: PSA 9 label for $300.00 delivered");
    assert.deepEqual(result.get("s")!.notes, []);
    assert.deepEqual(conditionNotes(review(5, "moderately-played", "Corners are worn.", "low").result), ["Corners are worn"]);
});
