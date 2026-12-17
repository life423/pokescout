import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Saved label readings from real searches, replayed through today's label checks.
// Each copy a search wrongly rejected becomes a "match" case here, so a later
// change cannot quietly bring the miss back. Rejections stay pinned the same way.
process.env.POKEMON_FLIPPER_STORAGE = "file";
process.env.POKEMON_FLIPPER_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pokescout-graded-replay-"));
const { reconcileListingReading } = await import("../../server/search/listing-review.ts");
const { prepareSlabReading } = await import("../../server/search/graded/slab-evidence.ts");
const { checkSlab } = await import("../../server/search/graded/eligibility.ts");
const { parseCardSearch } = await import("../../server/search/card-search.ts");

const folder = path.join(import.meta.dirname, "../fixtures/graded-replay");
for (const file of fs.readdirSync(folder).filter(name => name.endsWith(".json"))) {
    const { criteria, cases } = JSON.parse(fs.readFileSync(path.join(folder, file), "utf8"));
    test(`graded replay ${file}: no genuine copy is rejected and no wrong copy passes`, t => {
        const target = parseCardSearch(criteria);
        const missed: string[] = [], passed: string[] = [], doubted: string[] = [];
        for (const item of cases) {
            const reading = prepareSlabReading(structuredClone(item.extraction), item.labelViews);
            const review = reconcileListingReading(reading, item.details, target, item.photos, item.details.retrievedAt, item.details.shippingDestination ?? null, undefined, item.labelViews);
            checkSlab(review, item.slabStatus, target, item.labelViews);
            if (item.expectedTotal !== undefined) {
                assert.equal(review.eligibleForComparison, true, review.remainingQuestions.join(", "));
                assert.deepEqual(review.unresolvedFields, []);
                assert.equal(review.slabLabel?.grader, criteria.grader);
                assert.equal(review.slabLabel?.grade, criteria.grade);
                assert.equal(review.refreshedTerms?.total, item.expectedTotal);
            }
            const accepted = Boolean(review.slabLabel) && review.verdict !== "conflicting-evidence";
            if (item.expected === "match" && !accepted) missed.push(`${item.listingId} (${item.note}): ${review.summary}`);
            if (item.expected === "reject" && accepted) passed.push(`${item.listingId} (${item.note})`);
            // A copy the photos cannot settle stays out of the picks, but as unsure: it gets a second look.
            if (item.expected === "unsure" && (accepted || !review.labelUnsure)) doubted.push(`${item.listingId} (${item.note}): expected unsure`);
            // A wrong copy is rejected on proof; it must not spend a second look.
            if (item.expected === "reject" && review.labelUnsure) doubted.push(`${item.listingId} (${item.note}): ${review.labelUnsure}`);
        }
        const matches = cases.filter((item: { expected: string }) => item.expected === "match").length;
        t.diagnostic(`miss rate ${missed.length}/${matches}, wrong copies accepted ${passed.length}/${cases.filter((item: { expected: string }) => item.expected === "reject").length}`);
        assert.deepEqual(missed, [], "genuine copies rejected");
        assert.deepEqual(passed, [], "wrong copies accepted");
        assert.deepEqual(doubted, [], "unsure and rejected copies classified wrongly");
    });
}
