import test from "node:test";
import assert from "node:assert/strict";
import { batchWriter, withReviewCost, recordCharge, correctScan, listingRows, gradeRow, decision, historyEnabled, type Observation } from "../../server/db/observations.ts";
import { identifiers } from "../../server/ebay/deletion-notice.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { PhotoGradeResult } from "../../shared/photo-grade.ts";

const details = { id: "v1|123456789012|0", seller: { username: "PrivateSeller" }, title: "PRIVATE_TITLE",
    price: 30, shipping: null, shippingDestination: "PRIVATE_DEST", buyingOption: "FIXED_PRICE", endTime: null } as ListingDetails;
const review = { listingId: details.id, reviewStage: "condition", checkedAt: "2026-12-01T05:00:00Z", verdict: "likely-match",
    listingSnapshot: details, conditionAssessment: { condition: "lightly-played", grade: 6, cgcGrade: 6.5,
    findings: [{ detail: "Corner nick", photoIndices: [1] }] }, observations: [{ source: "title", evidence: details.title }] } as unknown as ListingReview;
const photos = [{ hash: "a".repeat(64), url: "PRIVATE_PHOTO" }];
const rows = (history = false, listing = details) => listingRows(listing, review, photos, "model", "search", history);
test("off by default, seller is purgeable but no listing terms or destination accompany the photo verdict", () => {
    for (const value of [undefined, "false", "1", "yes", "TRUE"]) assert.equal(historyEnabled(value), false);
    assert.equal(historyEnabled("true"), true);
    const result = rows();
    assert.deepEqual(result.map(r => r.table), ["listing_verdicts"]);
    assert.doesNotMatch(JSON.stringify(result), /PrivateSeller|PRIVATE_|shipping|price/i);
    assert.equal(result[0]!.seller, identifiers(details.seller! as any)[0]);
    assert.equal(result[0]!.data.grade, 6);
    assert.equal(result[0]!.data.cgcGrade, 6.5);
    assert.match(JSON.stringify(result), /Corner nick/);
    assert.notEqual(result[0]!.key, listingRows(details, review, [{ hash: "b".repeat(64) }], "model", "search", false)[0]!.key);
    assert.equal(rows(true, { ...details, seller: null }).length, 0);
});
test("opted-in listing history preserves unknown versus free shipping and excludes destination", () => {
    for (const shipping of [null, 0, 1.25]) {
        const history = rows(true, { ...details, shipping }).find(r => r.table === "ebay_listing_history")!;
        assert.equal(history.data.shipping, shipping);
        assert.equal(history.data.sellerId, details.seller!.username);
        assert.doesNotMatch(JSON.stringify(history), /PRIVATE_DEST|PRIVATE_PHOTO/);
    }
});
test("Grade records keep the two hashes, note and answers without user ID or image bytes", () => {
    const row = gradeRow("PRIVATE_OWNER", { id: "grade", noteAnswers: [{ answer: "Nick" }] } as PhotoGradeResult,
        "edge?", ["data:image/jpeg;base64,YQ==", "data:image/jpeg;base64,Yg=="]);
    assert.match(JSON.stringify(row), /Nick/);
    assert.doesNotMatch(JSON.stringify(row), /PRIVATE_OWNER|base64/);
    assert.equal(new Set(row.data.photoHashes as string[]).size, 2);
});
test("A grade record keeps the AI's own grade beside the one our wear limits allow", () => {
    const finding = { area: "surface", severity: "moderate", detail: "Scratches", photoIndices: [1, 3] };
    const row = gradeRow("owner", { id: "grade", psa: 5, cgc: 5.5 } as PhotoGradeResult, null, ["a"],
        { conditionAssessment: { grade: 7, cgcGrade: 7.5, condition: "near-mint", findings: [finding] } });
    assert.equal(row.data.psa, 5);
    const reading = row.data.reading as { psa: number; cgc: number; findings: unknown[] };
    assert.deepEqual([reading.psa, reading.cgc, reading.findings], [7, 7.5, [finding]]);
    assert.equal("reading" in gradeRow("owner", { id: "grade" } as PhotoGradeResult, null, ["a"], null).data, false);
});
test("a missed listing is not grouped with a reviewed alternative", () => {
    assert.equal(decision(undefined, false, "ceiling"), "ceiling");
    assert.equal(decision(undefined, false, "timeout"), "timeout");
    assert.equal(decision({ ...review, verdict: "conflicting-evidence" }, false), "rejected");
    assert.equal(decision({ ...review, refreshedTerms: { total: null } } as ListingReview, false), "no-quote");
    assert.equal(decision({ ...review, refreshedTerms: { total: null } } as ListingReview, false, undefined, true), "no-quote");
    assert.equal(decision({ ...review, refreshedTerms: { total: null } } as ListingReview, false, undefined, false), "no-lookup");
    assert.equal(decision(review, true), "finalist-dropped");
    assert.equal(decision({ ...review, eligibleForComparison: true }, false), "not-picked");
    const graded = (confidence: string) => ({ ...review, eligibleForComparison: true, strongGrade: true,
        photos: [{ index: 1, url: "front.jpg" }, { index: 2, url: "back.jpg" }],
        conditionAssessment: { condition: "lightly-played", grade: 6, confidence, summary: "Seen",
            coverage: { front: true, back: true, surface: true }, findings: [
                { area: "front", severity: "none-visible", detail: "Clear front", photoIndices: [1] },
                { area: "back", severity: "minor", detail: "Back corner nick", photoIndices: [2] },
                { area: "corners", severity: "minor", detail: "Seen", photoIndices: [2] }] } }) as unknown as ListingReview;
    assert.equal(decision(graded("medium"), false), "not-picked");
    assert.equal(decision(graded("low"), false), "unsure-grade");
    assert.equal(decision({ ...graded("medium"), photos: [] }, false), "unsure-grade");
});
test("a SQL failure never reaches callers or strands later batches", async () => {
    const writes: Observation[][] = [];
    const queue = batchWriter(async batch => { writes.push(batch); if (writes.length === 1) throw new Error("offline"); });
    for (let i = 0; i < 18; i++) queue.add(rows()[0]!);
    assert.equal(writes.length, 0);
    await queue.flush();
    queue.add(rows()[0]!);
    await queue.flush();
    assert.deepEqual(writes.map(batch => batch.length), [18, 1]);
});

test("concurrent photo checks never inherit another listing's price or model", async () => {
    const costs = await Promise.all([0.03, 0.04].map(usd => withReviewCost(async () => {
        recordCharge("review", usd);
        await Promise.resolve();
        return rows()[0]!.data.costUsd;
    })));
    assert.deepEqual(costs, [0.03, 0.04]);
    assert.equal(rows()[0]!.data.costUsd, 0);
});

test("a scan correction can choose only a server-provided printing on that scan", () => {
    const scan = { options: [{ catalogId: "base", edition: "unlimited" }, { catalogId: "base", edition: "shadowless" }] };
    assert.equal(correctScan(scan, 1)?.edition, "shadowless");
    for (const i of [-1, 2, 0.5, "0", null]) assert.equal(correctScan(scan, i), undefined);
});
