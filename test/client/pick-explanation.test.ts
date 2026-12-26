import { PHOTO_GRADES_SHOWN } from "../../shared/photo-grades.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { explainPicks } from "../../client/src/components/find/pick-explanation.ts";
import type { SearchListing } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";

const listing = (id: string, total: number) => ({ id, total, image: `https://i.ebayimg.com/${id}.jpg`, url: `https://www.ebay.com/itm/${id}` }) as unknown as SearchListing;
const review = (grade: number, condition: string, summary = "Card appears clean.", confidence = "medium") =>
    ({ result: { conditionAssessment: { grade, cgcGrade: grade + .5, condition, summary, confidence, findings: [] } } as unknown as ListingReview });

test("the best pick counts the whole search and explains only itself", () => {
    const pick = listing("a", 80), next = listing("b", 94.5), cheap = listing("c", 59.99);
    const reviews = { a: review(7, "near-mint", "No clear scratches or dents on the front; holo reflections limit fine surface inspection."), b: review(7, "near-mint"), c: review(6, "lightly-played") };
    const result = explainPicks([{ listing: pick }, { listing: next }], [pick, next, cheap], reviews, 412);
    const best = result.get("a")!;
    assert.equal(best.headline, "Best value of 412 copies checked");
    assert.equal(best.verdict, "Best value of 412 copies checked: near mint for $80.00 delivered".replace("near", PHOTO_GRADES_SHOWN ? "our photo grade PSA 7, near" : "near"));
    assert.equal("copies" in best, false);
    assert.deepEqual(best.reasons, ["Cheapest in this condition or better"]);
    assert.equal(best.compared, 3);
    // The second pick is compared with the best pick, not called the best itself.
    const second = result.get("b")!;
    assert.equal(second.headline, "Second-best value of 412 copies checked");
});

test("graded picks read the label", () => {
    const slab = { result: { slabLabel: { grader: "PSA", grade: "9", edition: "unlimited", finish: "holo" } } as unknown as ListingReview };
    const result = explainPicks([{ listing: listing("s", 300) }], [], { s: slab }, 20);
    assert.equal(result.get("s")!.verdict, "Best value of 20 copies checked: PSA 9 label for $300.00 delivered");
    assert.deepEqual(result.get("s")!.reasons, []);
});

test("a pick gives only true reasons to buy it, never its wear", () => {
    const pick = listing("a", 35.03), other = listing("b", 61.86);
    const word = (grade: number) => grade >= 7 ? "near-mint" : "lightly-played";
    const explained = (grade: number, otherGrade: number, pool = [pick, other], picks = [{ listing: pick }]) =>
        explainPicks(picks, pool, { a: review(grade, word(grade), "Light edge wear."), b: review(otherGrade, word(otherGrade)) }, 42).get("a")!;
    assert.deepEqual(explained(6, 8).reasons, ["Cheapest of these copies with shipping"]);
    assert.deepEqual(explained(8, 6).reasons, ["Cheapest of these copies with shipping", "Best condition of these copies"]);
    assert.deepEqual(explained(6, 8, [pick]).reasons, ["The only copy that passed every check"]);
    // The same word on both cards leaves only the wear to compare, and a copy shown in better condition rules out both.
    assert.deepEqual(explained(8, 7).reasons, ["Cheapest of these copies with shipping", "Least wear of these copies"]);
    const seller = explainPicks([{ listing: pick }], [pick, other], { a: review(8, "lightly-played"), b: review(7, "near-mint") }, 42).get("a")!;
    assert.deepEqual(seller.reasons, ["Cheapest of these copies with shipping"]);
    // A dearer pick says what the extra money buys, and nothing at all when a cheaper copy graded as high.
    const dear = listing("a", 80);
    assert.deepEqual(explained(8, 6, [dear, other], [{ listing: dear }]).reasons, ["Cheapest in this condition or better", "Best condition of these copies"]);
    assert.deepEqual(explained(7, 7, [dear, other], [{ listing: dear }]).reasons, []);
    assert.deepEqual(explained(7, 7, [dear, other], [{ listing: other }, { listing: dear }]).reasons, []);
});
