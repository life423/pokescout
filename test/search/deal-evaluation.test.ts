import { PHOTO_GRADES_SHOWN } from "../../shared/photo-grades.ts";
import { clearStampArea } from "./printing-fixture.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { createDealEvaluator, parseDealSales, loadDealMarketComparisons, MARKET_CONTEXT_BUDGET_MS, passesPhotoChecks } from "../../server/search/deal-evaluation.ts";
import { checkCase, type FindCase } from "../../scripts/find-cases.ts";
import { sentComparisons } from "../../server/db/search-audit.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { BenchmarkEvidence, benchmarkEvidence } from "../../server/search/benchmark-evidence.ts";
import { listingSourceFingerprint } from "../../server/search/listing-source.ts";
import { dealEvidenceKey, supportedReview } from "../../shared/deals.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import { rememberSearchSummaries, sellerDescriptionNotes, type ListingDetails } from "../../server/ebay/listings.ts";
import { getProviderContext, withProviderContext } from "../../server/lib/provider-context.ts";
import { getAiUsageContext } from "../../server/ai/usage-context.ts";
import { StorageUnavailableError } from "../../server/storage/index.ts";
import { SpendingLeaseError } from "../../server/lib/spending-lease.ts";
import { PriceResearchBudgetError } from "../../server/pricing/research-budget.ts";
import { EbayError } from "../../server/ebay/api.ts";
import { EbayBudgetError } from "../../server/ebay/daily-budget.ts";
import { createSearchBrowseBudget } from "../../server/ebay/search-budget.ts";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const at = "2026-11-27T19:00:00.000Z", searchId = "a23e726a-0323-442a-bd36-e57d5bed6015";
const criteria = parseCardSearch({ name: "Mewtwo", number: "10/102", set: "Base Set", year: 1999, edition: "unlimited", finish: "holo", condition: "any" });
const id = (index: number) => `v1|${120000000000 + index}|0`;
function listing(index = 1, price = 100): ListingDetails {
    return { id: id(index), title: "1999 Mewtwo 10/102 Base Set Unlimited Holo", url: `https://www.ebay.com/itm/${120000000000 + index}`,
        images: ["https://i.ebayimg.com/images/g/front/s-l1600.jpg", "https://i.ebayimg.com/images/g/back/s-l1600.jpg"],
        price, shipping: 0, shippingDestination: "10001", buyingOption: "FIXED_PRICE", bids: 0, endTime: null, availability: "ACTIVE",
        seller: { username: "fixture", feedbackPercentage: 99.9, feedbackScore: 1000 }, condition: "Ungraded", cardCondition: "Near mint or better", conditionNotes: [],
        aspects: { "Card Name": "Mewtwo", "Card Number": "10/102", Set: "Base Set", "Year Manufactured": "1999", Language: "English", Finish: "Holo", Edition: "Unlimited", Graded: "No" } };
}
function review(details: ListingDetails, grade = 8): ListingReview {
    return { listingId: details.id, checkedAt: at, mode: "deep", analysisOutcome: "assessed", verdict: "likely-match", summary: "Exact card supported", printingAssessment: clearStampArea(), printingStatus: "supported",
        reviewStatus: "complete", eligibleForComparison: true, unresolvedFields: [], sourceFingerprint: listingSourceFingerprint(details), observations: [], warnings: [], remainingQuestions: [],
        photos: details.images.map((url, index) => ({ index: index + 1, url })), availablePhotoCount: 2, reviewedPhotoCount: 2,
        resolvedIdentity: [{ field: "edition", value: "Unlimited", source: "photo", photoIndices: [1], evidence: "Visible edition region", sellerCorrections: [] }],
        photoCoverage: { attempted: 2, failed: 0, omitted: 0, duplicates: 0 }, reviewStage: "condition", identityStatus: "confirmed", conditionStatus: "complete", limitations: "Photographed condition only.",
        conditionAssessment: { condition: grade >= 8 ? "near-mint" : "lightly-played", grade, cgcGrade: grade, confidence: "high", coverage: { front: true, back: true, surface: true }, summary: "Clean surfaces",
            findings: [{ area: "edges", detail: grade >= 8 ? "Little visible edge whitening" : "Visible edge whitening", photoIndices: [2], severity: grade >= 8 ? "minor" : "moderate" }, { area: "back", severity: "none-visible", photoIndices: [2], detail: "Back visible." }, { area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." }] },
        refreshedTerms: { price: details.price, shipping: 0, total: details.price, shippingDestination: "10001", checkedAt: at, availability: "ACTIVE" } };
}
const pick = (listingId: string, reasonCode = "quality-for-price", comparisonListingId: string | null = null, findingIndex: number | null = 0) => ({ listingId, reasonCode, comparisonListingId, findingIndex });
const request = (listingIds = [id(1), id(2)]) => ({ searchId, criteria, listingIds });

test("a cheap front-only copy leaves both full and worn matches in the final picks", async () => {
    const rows = [listing(1, 8), listing(2, 50), listing(3, 45)];
    rows[0]!.images.pop();
    const f = fixture(rows, [8, 8, 5], { select: async () => ({ picks: [pick(id(2)), pick(id(3))] }) });
    const cheap = f.reviews.get(id(1))!;
    cheap.cautiousGrade = true;
    cheap.availablePhotoCount = cheap.reviewedPhotoCount = 1;
    cheap.conditionAssessment!.findings = [{ area: "front", severity: "none-visible", detail: "Front only", photoIndices: [1] }];
    const worn = f.reviews.get(id(3))!.conditionAssessment!;
    worn.condition = "moderately-played";
    worn.findings[1] = { area: "back", severity: "moderate", detail: "Visible whitening", photoIndices: [2] };
    const result = await f.evaluate(request(rows.map(r => r.id)));
    assert.deepEqual(result.recommendations.map(r => r.listingId).sort(), [id(2), id(3)]);
    assert.ok(result.excludedListingIds.includes(id(1)));
});

test("only assessed seller backs compete, even when that leaves fewer than five", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => listing(i + 1, 100 + i));
    const f = fixture(rows, rows.map(() => 8), { select: async () => ({ picks: [pick(id(4), "only-reviewed-match")] }) });
    const review = (i: number) => f.reviews.get(id(i))!;
    const findings = (i: number) => review(i).conditionAssessment!.findings;
    findings(1).splice(1, 1); // The coverage flag alone (including an older cautious grade) cannot establish the back.
    review(1).cautiousGrade = true;
    review(2).conditionConcerns = [{ kind: "stock-photo", photoIndices: [2], evidence: "Catalog back." }];
    findings(3)[1]!.severity = "unassessable";
    findings(4).push({ area: "back", severity: "unassessable", photoIndices: [], detail: "Another angle has glare." });
    findings(5)[1]!.photoIndices = [9]; // Not one of the downloaded photos.
    const answer = await f.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(answer.recommendations.map(p => p.listingId), [id(4)]);
    assert.deepEqual(answer.evaluatedListingIds, [id(4)]);
});

test("five supported choices can be ranked without requiring each alternative to beat the winner", async () => {
    const rows = Array.from({ length: 5 }, (_, index) => listing(index + 1, 100 + index));
    const f = fixture(rows, [8, 8, 8, 8, 8], { select: async () => ({ picks: rows.map((row, index) =>
        pick(row.id, "quality-for-price", rows[(index + 1) % rows.length]!.id)) }) });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.equal(result.recommendations.length, 5);
    assert.deepEqual(result.recommendations.map(row => row.listingId), rows.map(row => row.id));
    assert.match(result.recommendations[1]!.reason, /\$101\.00 delivered/);
    assert.doesNotMatch(result.recommendations[1]!.reason, /fixture's listing/);
});
function fixture(rows = [listing(1, 100), listing(2, 180)], grades = [6, 8], extra: any = {}) {
    const reviews = new Map(rows.map((row, i) => [row.id, review(row, grades[i] ?? 8)]));
    const defaults = { ready: async () => {}, destination: () => "10001", now: () => new Date(at),
        context: async (_search: string, listingId: string) => reviews.has(listingId) ? { criteria, review: reviews.get(listingId)! } : null,
        details: async (listingId: string) => rows.find(row => row.id === listingId)!, market: async () => [],
        // The second-opinion grade check confirms the saved grade unless a test says otherwise.
        verify: async (input: { listingId: string }) => reviews.get(input.listingId)!,
        select: async () => ({ picks: [pick(rows.at(-1)!.id, rows.length === 1 ? "only-reviewed-match" : "quality-for-price", rows.length === 1 ? null : rows[0]!.id)] }) };
    return { evaluate: createDealEvaluator({ ...defaults, ...extra }), reviews, rows };
}

test("local capture preserves first pick, alternatives, and provider call counts", async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "rank-with-capture-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const capture = new BenchmarkEvidence(searchId, "new", root);
    async function rank(observe: boolean) {
        const rows = [listing(1, 20), listing(2, 30)], reads: string[] = [];
        const f = fixture(rows, [6, 8], {
            select: async () => { reads.push("selection"); return { picks: [pick(id(1)), pick(id(2))] }; },
            finalist: async (listingId: string) => {
                reads.push(listingId);
                const item = { ...rows.find(row => row.id === listingId)!, retrievedAt: at };
                benchmarkEvidence()?.receipt(listingId, item, "getItem", "finalist");
                return item;
            },
        });
        const compare = () => f.evaluate(request());
        const result = await (observe ? capture.run(() => capture.compare(compare)) : compare());
        return { result, reads };
    }
    const off = await rank(false), on = await rank(true);
    await capture.finish();
    assert.ok(off.result.recommendations.length > 0 && off.reads.includes(id(1)));
    assert.deepEqual(on, off);
});

test("Raichu: consider an overlooked LP copy against the third pick even when the fifth is LP", async () => {
    const rows = [33.49, 32.24, 34.10, 19.99, 44.99, 35.95].map((price, i) => listing(i + 1, price));
    const f = fixture(rows, [6, 5, 5, 4, 6, 5], {
        select: async () => ({ picks: [1, 2, 3, 4, 5].map(i => pick(id(i))) }),
    });
    for (const i of [2, 3, 4]) f.reviews.get(id(i))!.conditionAssessment!.condition = "moderately-played";
    [6.5, 5, 5, 4.5, 6.5, 5.5].forEach((grade, i) => {
        f.reviews.get(id(i + 1))!.conditionAssessment!.cgcGrade = grade;
    });
    const compare = async () => (await f.evaluate(request(rows.map(row => row.id)))).recommendations.map(p => p.listingId);
    assert.deepEqual(await compare(), [1, 2, 6, 4, 5].map(id));
    f.reviews.get(id(6))!.backBorderRisk = "unresolved";
    assert.deepEqual(await compare(), [1, 2, 3, 4, 5].map(id));
    delete f.reviews.get(id(6))!.backBorderRisk;
    f.reviews.get(id(6))!.conditionAssessment!.confidence = "low";
    assert.deepEqual(await compare(), [1, 2, 3, 4, 5].map(id));
});

test("a fifth MP pick makes room for a close LP alternative only when both grades hold", async () => {
    const rows = [19.99, 28, 30, 33.49, 34.10, 35.95].map((price, i) => listing(i + 1, price));
    const f = fixture(rows, [4, 4, 4, 6, 5, 5], {
        select: async () => ({ picks: [1, 2, 3, 4, 5].map(i => pick(id(i))) }),
    });
    for (const i of [1, 2, 3, 5]) f.reviews.get(id(i))!.conditionAssessment!.condition = "moderately-played";
    const compare = async () => (await f.evaluate(request(rows.map(row => row.id)))).recommendations.map(p => p.listingId);
    assert.deepEqual(await compare(), [1, 2, 3, 4, 6].map(id));
    f.reviews.get(id(6))!.conditionAssessment!.cgcGrade = 4;
    assert.deepEqual(await compare(), [1, 2, 3, 4, 5].map(id));
});

test("a short answer fills the last spot by value rather than a costly duplicate grade", async () => {
    const rows = [2299, 1767, 1205, 2325, 12156, 1330].map((price, i) => listing(i + 1, price));
    const f = fixture(rows, [5, 4, 2, 4, 4, 2], {
        select: async () => ({ picks: [1, 2, 3, 4].map(i => pick(id(i))) }),
    });
    const conditions = ["lightly-played", "heavily-played", "damaged", "moderately-played", "moderately-played", "damaged"];
    rows.forEach((row, i) => { f.reviews.get(row.id)!.conditionAssessment!.condition = conditions[i]; });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(row => row.total), [2299, 1767, 2325, 1205, 1330]);
});

test("Bellossom: a verified lightly played replacement precedes a damaged raw pick even when it costs more", async () => {
    const rows = [15.13, 26.49, 28.50].map((price, i) => listing(i + 1, price));
    const checked: string[] = [];
    const f = fixture(rows, [1, 6, 6], {
        select: async () => ({ picks: [pick(id(1)), pick(id(2))] }),
        finalist: async (listingId: string) => {
            checked.push(listingId);
            return { ...rows.find(row => row.id === listingId)!, retrievedAt: at,
                availability: listingId === id(2) ? "OUT_OF_STOCK" : "ACTIVE" };
        },
    });
    const damaged = f.reviews.get(id(1))!.conditionAssessment!;
    damaged.condition = "damaged";
    damaged.summary = "Large patch of paper missing at the upper right.";
    damaged.findings.unshift({ area: "back", detail: damaged.summary, severity: "major", photoIndices: [2] });
    for (const i of [2, 3]) f.reviews.get(id(i))!.conditionAssessment!.condition = "lightly-played";
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(checked.sort(), rows.map(row => row.id));
    assert.deepEqual(result.recommendations.map(row => [row.total, row.label]), [[28.50, "best-overall"], [15.13, "good-deal"]]);
});

test("all cheaper, better equivalents precede a selected copy even when they trade grade for price", async () => {
    const rows = [listing(1, 100), listing(2, 120), listing(3, 150)];
    const f = fixture(rows, [6, 7, 5], { select: async () => ({ picks: [pick(id(3))] }) });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.equal(result.recommendations.at(-1)?.listingId, id(3));
});

test("only five strictly better equivalents allow a compact comparison entry", async () => {
    const rows = Array.from({ length: 7 }, (_, i) => listing(i + 1, 100 + i));
    const f = fixture(rows, [8, 8, 8, 8, 8, 8, 9], {
        select: async ({ prompt }: { prompt: string }) => {
            const offers = JSON.parse(prompt).candidates;
            assert.equal(offers.length, 7);
            assert.deepEqual(offers.filter((row: { contextOnly?: boolean }) => row.contextOnly)
                .map((row: { listingId: string }) => row.listingId), [id(6)]);
            assert.ok(offers[6].condition.findings.length);
            return { picks: [pick(id(7), "quality-for-price", id(1))] };
        },
    });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.equal(result.evaluatedListingIds.length, 7);
    assert.equal(result.recommendations[0]?.listingId, id(7));
});

test("an unavailable final detail lookup retains other supported deals", async () => {
    const rows = [listing(1), listing(2)];
    const f = fixture(rows, [8, 8], { details: async (listingId: string) => {
        if (listingId === id(1)) throw new Error("Listing unavailable");
        return rows[1]!;
    }, select: async () => ({ picks: [pick(id(2), "only-reviewed-match")] }) });
    const result = await f.evaluate(request());
    assert.deepEqual(result.evaluatedListingIds, [id(2)]);
    assert.deepEqual(result.excludedListingIds, [id(1)]);
    assert.equal(result.recommendations.length, 1);
});

test("an older held raw search page can rank candidates, but only a freshly checked finalist becomes a pick", async () => {
    const row = listing();
    const held = { ...row, retrievedAt: new Date(Date.parse(at) - 12 * 60_000).toISOString(), fromSearchSummary: true };
    let checks = 0, regrades = 0;
    const f = fixture([row], [8], { summary: () => held,
        finalist: async () => { checks++; return { ...row, retrievedAt: at }; },
        verify: async () => { regrades++; throw new Error("same-model second look must not run"); },
        select: async () => ({ picks: [pick(row.id, "only-reviewed-match")] }) });
    f.reviews.get(row.id)!.refreshedTerms!.checkedAt = held.retrievedAt;
    const result = await f.evaluate(request([row.id]));
    assert.equal(result.recommendations.length, 1);
    assert.equal(checks, 1);
    assert.equal(regrades, 0);
});

test("a delivery quote recovered early in a long search still competes, and is read again before it becomes a pick", async () => {
    const row = listing();
    // A recovered quote is a real listing read, so unlike a search page it carries no summary mark.
    const recovered = { ...row, retrievedAt: new Date(Date.parse(at) - 12 * 60_000).toISOString() };
    for (const live of [true, false]) {
        let checks = 0;
        const f = fixture([row], [8], { summary: () => recovered,
            finalist: async () => { checks++; return live ? { ...row, retrievedAt: at } : recovered; },
            select: async () => ({ picks: [pick(row.id, "only-reviewed-match")] }) });
        f.reviews.get(row.id)!.refreshedTerms!.checkedAt = recovered.retrievedAt;
        const result = await f.evaluate(request([row.id]));
        assert.equal(checks, 1);
        assert.equal(result.recommendations.length, live ? 1 : 0, "the old quote alone never becomes a pick");
    }
});

test("raw finalist clock checks the quote at receipt after a slow request", async () => {
    for (const skew of [0, 30_001]) {
        const row = listing();
        let now = Date.parse(at), reads = 0;
        const f = fixture([row], [8], { now: () => new Date(now), summary: () => row,
            finalist: async () => {
                reads++;
                now += 31_000;
                return { ...row, retrievedAt: new Date(now + skew).toISOString() };
            } });
        const result = await f.evaluate(request([row.id]));
        assert.equal(result.recommendations.length, skew ? 0 : 1, "only an actual future quote fails");
        assert.equal(result.checkedAt, new Date(now).toISOString());
        assert.equal(reads, 1);
    }
});

test("raw finalist clock expires a recovered quote while other picks or backups finish, without extra reads", async () => {
    for (const backup of [false, true]) for (const delay of [1_001, 1_000]) {
        const rows = Array.from({ length: 7 }, (_, i) => listing(i + 1, 100 + i));
        const reads: string[] = [];
        const start = Date.parse(at);
        let now = start;
        const f = fixture(rows, rows.map(() => 8), {
            now: () => new Date(now), summary: (key: string) => rows.find(row => row.id === key),
            select: async () => ({ picks: rows.slice(0, 5).map(row => pick(row.id)) }),
            finalist: async (key: string) => {
                reads.push(key);
                const row = rows.find(row => row.id === key)!;
                if (key === id(1)) return { ...row, retrievedAt: new Date(start - 299_000).toISOString() };
                if (backup && key === id(5)) return { ...row, availability: "UNAVAILABLE" };
                if (key === id(backup ? 6 : 4)) {
                    await new Promise<void>(resolve => setImmediate(resolve));
                    now += delay;
                }
                return { ...row, retrievedAt: new Date(now).toISOString() };
            },
        });
        const result = await f.evaluate(request(rows.map(row => row.id)));
        const expired = delay > 1_000;
        assert.deepEqual(result.recommendations.map(p => p.listingId),
            [1, 2, 3, 4, backup ? 6 : 5].slice(expired ? 1 : 0).map(id));
        assert.equal(result.recommendations[0]!.label, "best-overall");
        assert.equal(result.excludedListingIds.includes(id(1)), expired);
        assert.equal(result.evaluatedListingIds.includes(id(1)), !expired);
        assert.equal(result.evidence.some(e => e.listingId === id(1)), !expired);
        assert.deepEqual(reads.sort(), rows.slice(0, backup ? 6 : 5).map(row => row.id));
        assert.equal(result.checkedAt, new Date(now).toISOString());
    }
});

test("a sold, changed or uncheckable finalist is never recommended", async () => {
    for (const kind of ["sold", "price", "error"] as const) {
        const row = listing();
        const held = { ...row, retrievedAt: new Date(Date.parse(at) - 12 * 60_000).toISOString(), fromSearchSummary: true };
        const f = fixture([row], [8], { summary: () => held,
            finalist: async () => { if (kind === "error") throw new Error("unavailable"); return { ...row, retrievedAt: at,
                availability: kind === "sold" ? "UNAVAILABLE" : "ACTIVE", price: kind === "price" ? 110 : row.price }; },
            select: async () => ({ picks: [pick(row.id, "only-reviewed-match")] }) });
        f.reviews.get(row.id)!.refreshedTerms!.checkedAt = held.retrievedAt;
        const result = await f.evaluate(request([row.id]));
        assert.equal(result.recommendations.length, 0, kind);
        assert.equal(result.status, "insufficient-evidence");
    }
});

test("a damaged title cannot win on optimistic photos or suppress the next best offer", async () => {
    const cheap = { ...listing(1, 19.99), title: "Mewtwo 10/102 Holo Rare Base Set Unlimited Pokemon Damaged" };
    const other = listing(2, 32);
    const f = fixture([cheap, other], [6, 5], { select: async ({ prompt }) => {
        assert.deepEqual(JSON.parse(prompt).candidates.map(row => row.listingId), [other.id]);
        return { picks: [pick(other.id, "only-reviewed-match")] };
    } });
    assert.deepEqual((await f.evaluate(request())).recommendations.map(row => row.listingId), [other.id]);
    const fresh = fixture([other], [6], { finalist: async () => ({ ...other, cardCondition: "Damaged" }) });
    assert.equal((await fresh.evaluate(request([other.id]))).recommendations.length, 0);
});

test("one-sided galleries and repeated front shots cannot support a purchase recommendation", async () => {
    for (const side of ["front", "back"] as const) {
        const f = fixture([listing()], [6], { select: async () => assert.fail("unseen " + side) });
        f.reviews.get(id(1))!.conditionAssessment!.coverage[side] = false;
        const result = await f.evaluate(request([id(1)]));
        assert.deepEqual(result.evaluatedListingIds, []);
        assert.deepEqual(result.recommendations, []);
    }
});

test("the fresh seller label reaches the buyer without changing the photo grade", async () => {
    const copy = listing(1, 34.10);
    const f = fixture([copy], [5], { finalist: async () => ({ ...copy, cardCondition: "Heavily played (Poor)" }) });
    const result = await f.evaluate(request([id(1)]));
    assert.equal(result.recommendations[0]?.sellerCondition, "Heavily played (Poor)");
    assert.equal(f.reviews.get(id(1))!.conditionAssessment!.grade, 5);
});

test("[critical:damage] a damaged condition in fresh seller notes cannot be hidden behind a generic label", async () => {
    const row = listing();
    // Moltres 198864371648 used a dash in the seller's explicit condition field.
    for (const note of ["Seller description: Condition - DAMAGED", "Condition – DMG", "This is in Heavily Played/Damaged Condition", "The card is in damaged condition",
        "Significant edgewear, multiple creases and surface grime", "A surface crease below the artwork", "Starke Knicke", "Knick in der Karte",
        "Forte sgualcitura", "Leggera sgualcitura", "Pieghe sulla carta"]) {
        const f = fixture([row], [6], { finalist: async () => ({ ...row, conditionNotes: [note] }) });
        assert.equal((await f.evaluate(request([row.id]))).recommendations.length, 0, note);
    }
    for (const note of ["Sleeve condition - DAMAGED", "Condition - not damaged", "The sleeve is in damaged condition", "This is not in damaged condition",
        "Condition guide: cards in damaged condition may have scratches", "Ships protected against damage", "Keine Knicke", "Versand ohne Knicke", "Starke Knicke in der Verpackung",
        "Nessuna sgualcitura", "Senza pieghe", "Forte sgualcitura sulla confezione", "Leggera scoloritura"]) {
        const f = fixture([row], [6], { finalist: async () => ({ ...row, conditionNotes: [note] }) });
        assert.equal((await f.evaluate(request([row.id]))).recommendations.length, 1, note);
    }
});

test("a seller-disclosed crease cannot pass a contradictory optimistic photo grade", async () => {
    const row = listing();
    const f = fixture([row], [8], { finalist: async () => ({ ...row, retrievedAt: at,
        conditionNotes: ["Seller description: Card Notes: There is a crease that you can feel and see from the back top, but less noticeable from the front"] }),
        select: async () => ({ picks: [pick(row.id, "only-reviewed-match")] }) });
    const result = await f.evaluate(request([row.id]));
    assert.equal(result.recommendations.length, 0);
    assert.equal(result.status, "insufficient-evidence");
});

test("[critical:ink] Hitmonchan with ink on back cannot pass on an optimistic photo grade", async () => {
    for (const [suffix, expected] of [["No ink on back", 1], ["MP Ink on back", 0], ["Moderately PlayedInk on back", 0], ["Moderately PlayedNo ink on back", 1]] as const) {
        const base = listing(), row = { ...base, title: base.title + " " + suffix };
        const f = fixture([row], [7], { finalist: async () => ({ ...row, retrievedAt: at }),
            select: async () => ({ picks: [pick(row.id, "only-reviewed-match")] }) });
        assert.equal((await f.evaluate(request([row.id]))).recommendations.length, expected, suffix);
    }
});

test("[critical:peel] seller-disclosed peeling or tape on the card is withheld pending visual resolution", async () => {
    for (const [suffix, expected] of [["No small peel", 1], ["HP (Small Peel)", 0],
        ["HP POOR & TAPED", 0], ["Tape on back of card", 0], ["Sleeve taped for shipping", 1], ["Card is not taped", 1]] as const) {
        const base = listing(), row = { ...base, title: base.title + " " + suffix };
        const f = fixture([row], [7], { finalist: async () => ({ ...row, retrievedAt: at }),
            select: async () => ({ picks: [pick(row.id, "only-reviewed-match")] }) });
        assert.equal((await f.evaluate(request([row.id]))).recommendations.length, expected, suffix);
    }
});

test("[critical:creaseTitle] a seller title declaring a crease cannot become an optimistic recommendation", async () => {
    for (const [suffix, expected] of [["Small crease", 0], ["CREASED", 0], ["Crease on back", 0],
        ["No creases", 1], ["Crease-free", 1], ["Creased sleeve", 1]] as const) {
        const base = listing(), row = { ...base, title: base.title + " " + suffix };
        const f = fixture([row], [8], { finalist: async () => ({ ...row, retrievedAt: at }),
            select: async () => ({ picks: [pick(row.id, "only-reviewed-match")] }) });
        assert.equal((await f.evaluate(request([row.id]))).recommendations.length, expected, suffix);
        assert.equal(f.reviews.get(row.id)!.conditionAssessment!.grade, 8);
    }
});

test("[critical:disclosure] a disclosed crease needs a positive photo finding or a grade a creased card can have, not a negated mention", async () => {
    const row = listing();
    for (const [detail, grade, expected] of [["No crease is visible; there is wear.", 5, 0], ["No crease is visible; there is heavy wear.", 3, 1], ["A crease crosses the back.", 3, 1]] as const) {
        const f = fixture([row], [grade], { finalist: async () => ({ ...row, retrievedAt: at, conditionNotes: ["Seller description: There is a crease on the card"] }),
            select: async () => ({ picks: [pick(row.id, "only-reviewed-match")] }) });
        f.reviews.get(row.id)!.conditionAssessment!.findings = [{ area: "back", detail, severity: "major", photoIndices: [2] },
            { area: "edges", detail: "Edge wear is visible.", severity: "moderate", photoIndices: [2] }, { area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." }];
        const result = await f.evaluate(request([row.id]));
        assert.equal(result.recommendations.length, expected, detail);
    }
});

test("a worn copy whose seller names a tiny crease stays in the running, and the buyer is told about it", async () => {
    // Milotic ex 398418511908, December 26: graded 4 at $399, it was left out while a $673.53 copy graded 4 became a pick.
    const base = listing(), row = { ...base, title: `${base.title} (Very Small Border Crease)` };
    const f = fixture([row], [4], { finalist: async () => ({ ...row, retrievedAt: at }), select: async () => ({ picks: [pick(row.id, "only-reviewed-match")] }) });
    const result = await f.evaluate(request([row.id]));
    assert.deepEqual(result.recommendations.map(item => item.listingId), [row.id]);
    assert.match(result.verifiedReviews!.at(-1)!.conditionAssessment!.summary, /Seller mentions a crease\.$/);
});

test("a finalist accounting failure stops comparison instead of being treated as a missing listing", async () => {
    const row = listing();
    const f = fixture([row], [8], { finalist: async () => { throw new EbayBudgetError("Accounting unavailable", "ACCOUNTING"); },
        select: async () => ({ picks: [pick(row.id, "only-reviewed-match")] }) });
    await assert.rejects(f.evaluate(request([row.id])), { code: "EBAY_BUDGET_ACCOUNTING" });
});

test("Skarmory: losing the spending lease at final verification cannot turn a valid offer into no matches", async () => {
    const row = listing();
    let ready = false;
    const f = fixture([row], [8], {
        finalist: async () => {
            if (!ready) throw new SpendingLeaseError();
            return { ...row, retrievedAt: at };
        },
    });
    await assert.rejects(f.evaluate(request([row.id])), SpendingLeaseError);
    ready = true;
    const result = await f.evaluate(request([row.id]));
    assert.deepEqual(result.recommendations.map(pick => pick.listingId), [row.id]);
});

test("final price checks are limited to the five selected candidates", async () => {
    const rows = Array.from({ length: 8 }, (_, index) => listing(index + 1, 100 + index * 20));
    let checks = 0;
    const f = fixture(rows, rows.map(() => 8), {
        summary: (listingId: string) => ({ ...rows.find(row => row.id === listingId)!, retrievedAt: at, fromSearchSummary: true }),
        finalist: async (listingId: string) => { checks++; return { ...rows.find(row => row.id === listingId)!, retrievedAt: at }; },
        select: async () => ({ picks: rows.slice(0, 5).map((row, index) => pick(row.id, "quality-for-price", rows[(index + 1) % 5]!.id)) }),
    });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.equal(checks, 5);
    assert.equal(result.recommendations.length, 5);
});

test("a buying explanation never cites an unchecked comparison offer", async () => {
    const rows = Array.from({ length: 6 }, (_, index) => listing(index + 1, 100 + index * 50));
    const checked: string[] = [];
    const f = fixture(rows, [10, 9, 9, 9, 9, 6], {
        finalist: async (listingId: string) => { checked.push(listingId); return rows.find(row => row.id === listingId)!; },
        select: async () => ({ picks: [pick(rows[0]!.id, "quality-for-price", rows[5]!.id)] }),
    });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.equal(checked.includes(rows[5]!.id), false);
    assert.doesNotMatch(result.recommendations[0]!.reason, /another reviewed copy|\$350\.00/);
});

test("final checks stop at the same 30-call search cap", async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "finalist-budget-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const budget = createSearchBrowseBudget({ directory });
    for (let i = 0; i < 27; i++) await budget.reserve(searchId, async () => {});
    const rows = Array.from({ length: 5 }, (_, index) => listing(index + 1, 100 + index * 20));
    let dispatched = 0;
    const f = fixture(rows, rows.map(() => 8), {
        summary: (listingId: string) => ({ ...rows.find(row => row.id === listingId)!, retrievedAt: at, fromSearchSummary: true }),
        finalist: async (listingId: string) => { await budget.reserve(searchId, async () => {}); dispatched++; return { ...rows.find(row => row.id === listingId)!, retrievedAt: at }; },
        select: async () => ({ picks: rows.map((row, index) => pick(row.id, "quality-for-price", rows[(index + 1) % rows.length]!.id)) }),
    });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.equal(dispatched, 3);
    assert.equal((await budget.status(searchId))?.used, 30);
    assert.equal(result.recommendations.length, 3, "only actually checked finalists remain");
});

test("AI can choose the cleaner more expensive offer and gives an auditable condition/price reason", async () => {
    let prompt: any;
    const { evaluate, reviews } = fixture(undefined, undefined, { select: async (value: any) => {
        prompt = JSON.parse(value.prompt);
        assert.equal(getProviderContext().searchId, searchId); assert.equal(getAiUsageContext().searchId, searchId);
        return { picks: [pick(id(2), "quality-for-price", id(1)), pick(id(1), "lower-total", id(2))] };
    } });
    const result = await evaluate(request());
    assert.equal(result.status, "complete");
    assert.deepEqual(result.recommendations.map(row => [row.listingId, row.label]), [[id(2), "best-overall"], [id(1), "good-deal"]]);
    assert.match(result.recommendations[0]!.reason, /Little visible edge whitening/);
    assert.match(result.recommendations[0]!.reason, /\$80\.00 more/);
    assert.match(result.recommendations[1]!.reason, /Visible edge whitening/);
    assert.equal(result.evidence[0]!.key, dealEvidenceKey(reviews.get(id(1))!));
    assert.equal(prompt.candidates.length, 2); assert.equal(prompt.candidates[1].total, 180);
    assert.deepEqual(result.marketComparisons, []); assert.match(result.notice, /not a resale valuation/);
});
test("a sole eligible offer still receives a final AI decision without below-market or sales requirements", async () => {
    let decisions = 0;
    const { evaluate } = fixture([listing()], [8], { select: async () => { decisions++; return { picks: [pick(id(1), "only-reviewed-match")] }; } });
    const result = await evaluate(request([id(1)]));
    assert.equal(decisions, 1); assert.equal(result.recommendations[0]!.listingId, id(1)); assert.match(result.recommendations[0]!.reason, /only fully reviewed/);
});
test("saved photo identity survives wrong seller fields through final deal selection", async () => {
    const row = listing();
    row.title = "2021 Japanese Charizard Celebrations 4/102 1st Edition Non Holo PSA 9";
    row.condition = "Graded";
    row.aspects = { ...row.aspects, "Card Name": "Charizard", "Card Number": "4/102", Set: "Celebrations", Language: "Japanese", Finish: "Non Holo", Edition: "1st Edition", "Professional Grader": "PSA", Grade: "9", "Year Manufactured": "2021" };
    const f = fixture([row], [8], { select: async (request: any) => {
        const candidate = JSON.parse(request.prompt).candidates[0];
        assert.equal(candidate.sellerTitle, undefined, "seller wording never reaches the ranking");
        assert.equal(candidate.sellerFeedbackPercentage, undefined, "sellers above the feedback floor are treated equally");
        assert.equal(candidate.title, undefined, "An unqualified title must not masquerade as the assessed identity");
        assert.equal(candidate.resolvedIdentity.find((item: any) => item.field === "name").value, "Mewtwo");
        assert.equal(candidate.resolvedIdentity.find((item: any) => item.field === "year").source, "catalog");
        assert.deepEqual(candidate.resolvedIdentity.find((item: any) => item.field === "name").sellerCorrections, ["Seller text differs"]);
        assert.match(request.instructions, /Seller wording and seller feedback are not supplied/);
        return { picks: [pick(id(1), "only-reviewed-match")] };
    } });
    const saved = f.reviews.get(id(1))!;
    saved.resolvedIdentity = ([ ["name", "Mewtwo"], ["number", "10/102"], ["set", "Base Set"], ["language", "English"], ["finish", "holo"], ["edition", "unlimited"], ["grader", "raw"], ["year", "1999"] ] as const)
        .map(([field, value]) => ({ field, value, source: field === "year" ? "catalog" : "photo", photoIndices: [1], evidence: "Readable original front identity", sellerCorrections: ["Seller text differs"] }));
    saved.observations = [{ field: "name", value: "Charizard", source: "title", photoIndex: null, evidence: row.title, relation: "conflicts", supersededByPhoto: true }];
    assert.equal((await f.evaluate(request([id(1)]))).recommendations.length, 1);
    saved.resolvedIdentity.find(value => value.field === "name")!.value = "Charizard";
    assert.equal((await f.evaluate(request([id(1)]))).recommendations.length, 0, "Actual wrong photographed card must still fail");
});

test("unresolved or conflicting photo facts cannot be waived by a seller-correction flag", async () => {
    for (const source of ["photo", "title"] as const) {
        const f = fixture([listing()], [8], { select: async () => assert.fail("Unresolved identity spent final comparison") });
        const saved = f.reviews.get(id(1))!;
        saved.observations = [{ field: "name", value: "Charizard", source, photoIndex: source === "photo" ? 1 : null, evidence: "Different card name", relation: "conflicts", supersededByPhoto: true }];
        if (source === "photo") saved.resolvedIdentity = [{ field: "name", value: "Mewtwo", source: "photo", photoIndices: [2], evidence: "Other front", sellerCorrections: [] }];
        assert.equal((await f.evaluate(request([id(1)]))).status, "insufficient-evidence");
    }
});
test("forged client grades/prices, duplicate IDs and arbitrary IDs fail before storage or provider work", async () => {
    const { evaluate } = fixture(undefined, undefined, { ready: async () => assert.fail("invalid input started work") });
    for (const value of [{ ...request(), grade: 10 }, { ...request(), prices: [1, 2] }, request([id(1), id(1)]), request(["https://evil.test"]), { ...request(), searchId: "arbitrary" }])
        await assert.rejects(evaluate(value), /same current search/);
});
test("only owner-saved receipts for identical criteria can authorize comparison", async () => {
    const { evaluate } = fixture(undefined, undefined, { context: async () => ({ criteria: { ...criteria, edition: "first-edition" }, review: review(listing()) }),
        details: async () => assert.fail("wrong private criteria read details"), select: async () => assert.fail("wrong private criteria spent AI") });
    const result = await evaluate(request());
    assert.equal(result.status, "insufficient-evidence"); assert.deepEqual(result.evaluatedListingIds, []);
});
test("a raw edition correction must cite the reviewed gallery even with both sides assessed", () => {
    const row = listing();
    row.title = "1999 Mewtwo 10/102 Base Set 1st Edition Holo";
    row.aspects.Edition = "1st Edition";
    const saved = review(row);
    const assessment = saved.conditionAssessment!;
    assessment.findings.push(
        { area: "front", severity: "none-visible", detail: "Full front visible", photoIndices: [1] },
        { area: "back", severity: "none-visible", detail: "Full back visible", photoIndices: [2] });
    const edition = saved.resolvedIdentity![0]!;
    const eligible = () => passesPhotoChecks(row, saved, criteria, Date.parse(at));
    assert.equal(eligible(), true, "the reviewed front can correct seller wording");
    edition.value = "1st Edition";
    assert.equal(eligible(), false, "the wrong edition cannot qualify");
    edition.value = "Unlimited";
    for (const side of ["front", "back"] as const) {
        assessment.coverage[side] = false;
        assert.equal(eligible(), false, side);
        assessment.coverage[side] = true;
    }
    for (const indices of [[], [3], [1, 3]]) {
        edition.photoIndices = indices;
        assert.equal(eligible(), false, "an absent photo cannot override the seller's edition");
    }
});

test("missing numeric grade, initial-only evidence or unresolved printing cannot be a deal", async () => {
    for (const edit of [{ mode: "initial" }, { printingStatus: "unresolved" }, { printingStatus: "conflicting" }, { unresolvedFields: ["edition"] },
        { analysisOutcome: "invalid-response" }, { conditionAssessment: { ...review(listing()).conditionAssessment, grade: null } },
        { reviewedPhotoCount: 1 }, { conditionStatus: "not-reviewed" }]) {
        const f = fixture([listing()], [8], { select: async () => assert.fail("unsupported evidence spent AI") });
        Object.assign(f.reviews.get(id(1))!, edit);
        assert.equal((await f.evaluate(request([id(1)]))).status, "insufficient-evidence");
    }
});
test("seller changes, stale terms, different destination, ended offers and changed money reject the receipt", async () => {
    for (const edit of [{ title: "1999 Mewtwo 10/102 Base Set Unlimited Holo different photo notes" }, { price: 120 }, { shippingDestination: "90210" },
        { availability: "UNAVAILABLE" }, { seller: { username: "fixture", feedbackPercentage: 90, feedbackScore: 100 } }]) {
        const f = fixture([listing()], [8], { select: async () => assert.fail("stale receipt spent AI") });
        Object.assign(f.rows[0]!, edit);
        assert.equal((await f.evaluate(request([id(1)]))).recommendations.length, 0);
    }
    const f = fixture([listing()], [8], { select: async () => assert.fail("expired quote spent AI") });
    f.reviews.get(id(1))!.refreshedTerms!.checkedAt = "2026-11-27T18:50:00Z";
    assert.equal((await f.evaluate(request([id(1)]))).recommendations.length, 0);
});
test("all-invalid identifiers and fabricated amounts still fail cleanly", async () => {
    const invalid = [ { picks: [pick(id(99), "quality-for-price", id(1))] },
        { picks: [{ ...pick(id(2), "quality-for-price", id(1)), estimatedValue: 600 }] } ];
    for (const value of invalid) {
        const { evaluate } = fixture(undefined, undefined, { select: async () => value });
        await assert.rejects(evaluate(request()), /saved|comparison/);
    }
});

test("accepted LP6 overall choice survives an unsupported MP5 cleaner claim while retaining the HP3 lower-total alternative", async () => {
    const rows = [listing(1, 199.99), listing(2, 92.72), listing(3, 49.99)];
    let calls = 0;
    const accepted = { picks: [pick(id(1), "quality-for-price", id(2)), pick(id(2), "cleaner-copy", id(1), 4), pick(id(3), "lower-total", id(1))] };
    const f = fixture(rows, [6, 5, 3], { select: async () => { calls++; return accepted; } });
    const best = f.reviews.get(id(1))!, wrongAlternative = f.reviews.get(id(2))!, lower = f.reviews.get(id(3))!;
    best.conditionAssessment!.condition = "lightly-played";
    wrongAlternative.conditionAssessment!.condition = "moderately-played";
    wrongAlternative.conditionAssessment!.findings = [...Array.from({ length: 5 }, () => ({ area: "back" as const, detail: "Back center has a substantial scuffed patch", photoIndices: [2], severity: "major" as const })),
        { area: "corners" as const, detail: "Corners show visible whitening", photoIndices: [1], severity: "moderate" as const }, { area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." }];
    lower.conditionAssessment!.condition = "heavily-played";
    const before = JSON.stringify(accepted);
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.equal(result.status, "complete"); assert.equal(calls, 1);
    assert.deepEqual(result.recommendations.map(row => [row.listingId, row.label]), [[id(1), "best-overall"], [id(2), "good-deal"], [id(3), "good-deal"]]);
    assert.equal(result.omittedAlternativeCount, 0);
    assert.match(result.recommendations[2]!.reason, /\$150\.00 less/);
    assert.equal(JSON.stringify(accepted), before, "Keep accepted model output unchanged");
    assert.doesNotMatch(result.notice, /omitted|invalid|unsupported alternative/);
});
test("a raw copy whose corners and edges or back were not seen, or with low confidence, is never recommended", async () => {
    const rows = [listing(1, 75.57), listing(2, 205.73)];
    const f = fixture(rows, [8, 6], { select: async () => ({ picks: [pick(id(1), "quality-for-price", id(2)), pick(id(2), "quality-for-price", id(1))] }) });
    const holder = f.reviews.get(id(1))!;
    holder.conditionAssessment!.findings = holder.conditionAssessment!.findings.map(finding =>
        ["corners", "edges"].includes(finding.area) ? { ...finding, severity: "unassessable" as const } : finding);
    holder.conditionAssessment!.findings.push({ area: "front", detail: "Front looks clean through the holder", photoIndices: [1], severity: "none-visible" });
    let result = await f.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(row => row.listingId), [id(2)]);
    assert.ok(result.excludedListingIds.includes(id(1)), "the hidden-corner copy stays among the checked copies, not deleted");
    const g = fixture(rows, [8, 6], { select: async () => ({ picks: [pick(id(1), "quality-for-price", id(2)), pick(id(2), "quality-for-price", id(1))] }) });
    g.reviews.get(id(1))!.conditionAssessment!.confidence = "low";
    result = await g.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(row => row.listingId), [id(2)]);
    const h = fixture(rows, [8, 6], { select: async () => ({ picks: [pick(id(1), "quality-for-price", id(2)), pick(id(2), "quality-for-price", id(1))] }) });
    h.reviews.get(id(1))!.conditionAssessment!.coverage.back = false;
    result = await h.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(row => row.listingId), [id(2)], "a copy whose back was not seen is not recommended");
});
test("cancellation after accepted selection starts no further work", async () => {
    const controller = new AbortController();
    let marketCalls = 0;
    const { evaluate } = fixture(undefined, undefined, { select: async () => { controller.abort(); return { picks: [pick(id(2), "quality-for-price", id(1))] }; },
        market: async () => { marketCalls++; return []; } });
    await assert.rejects(evaluate(request(), controller.signal), { name: "AbortError" });
    assert.equal(marketCalls, 1, "Optional market work precedes the final decision");
});
test("optional market timeout awaits provider settlement and then compares without sale context", async () => {
    const deadline = new AbortController(), parent = new AbortController();
    let selected = false, settled = false, marketCalls = 0;
    const { evaluate } = fixture(undefined, undefined, {
        select: async () => { assert(settled); selected = true; return { picks: [pick(id(2), "quality-for-price", id(1))] }; },
        marketDeadline: (milliseconds: number) => { assert.equal(selected, false); assert.equal(milliseconds, 15_000); assert.equal(milliseconds, MARKET_CONTEXT_BUDGET_MS); return deadline.signal; },
        market: async (_criteria: unknown, _review: unknown, signal: AbortSignal) => {
            marketCalls++; assert.notEqual(signal, parent.signal); assert.equal(signal.aborted, false);
            deadline.abort(new DOMException("Optional market context timed out", "TimeoutError"));
            assert.equal(signal.reason, deadline.signal.reason);
            await new Promise<void>(resolve => setImmediate(resolve)); settled = true;
            throw signal.reason;
        },
    });
    const result = await evaluate(request(), parent.signal);
    assert(settled); assert.equal(marketCalls, 1); assert.equal(parent.signal.aborted, false);
    assert.equal(result.status, "complete"); assert.equal(result.recommendations[0]!.listingId, id(2));
    assert.deepEqual(result.marketComparisons, []); assert.match(result.notice, /recorded-sale context is unavailable/);
});
test("external cancellation during optional market context propagates the original abort reason", async () => {
    const parent = new AbortController(), reason = new DOMException("User stopped this search", "AbortError");
    let received: AbortSignal | undefined;
    const { evaluate } = fixture(undefined, undefined, { market: async (_criteria: unknown, _review: unknown, signal: AbortSignal) => {
        received = signal; parent.abort(reason); assert.equal(signal.reason, reason);
        throw new DOMException("Market lookup interrupted", "TimeoutError");
    } });
    await assert.rejects(evaluate(request(), parent.signal), error => error === reason);
    assert(received?.aborted);
});
test("optional market deadlines never downgrade storage or accounting failures", async () => {
    for (const failure of [new StorageUnavailableError("Cannot save accepted market evidence"), new PriceResearchBudgetError("Cannot settle accepted provider usage", "STORAGE")]) {
        const deadline = new AbortController();
        const { evaluate } = fixture(undefined, undefined, { marketDeadline: () => deadline.signal,
            market: async () => { deadline.abort(new DOMException("Optional context timed out", "TimeoutError")); throw failure; } });
        await assert.rejects(evaluate(request()), error => error === failure);
    }
});
test("detail validation stays at four workers and every eligible listing reaches final comparison", async () => {
    let active = 0, peak = 0, compared = 0;
    const rows = Array.from({ length: 200 }, (_, i) => listing(i + 1, 100 + i * 50));
    const { evaluate } = fixture(rows, rows.map((_, i) => Math.min(10, 4 + Math.floor(i / 3))), {
        details: async (listingId: string) => { active++; peak = Math.max(peak, active); await new Promise<void>(resolve => setImmediate(resolve)); active--; return rows.find(row => row.id === listingId)!; },
        select: async (value: any) => { const c = JSON.parse(value.prompt).candidates; compared = c.length;
            assert(c.some((row: any) => row.total >= 900)); return { picks: [pick(c.at(-1).listingId, "quality-for-price", c[0].listingId)] }; } });
    const result = await evaluate(request(rows.map(row => row.id)));
    assert.equal(peak, 4); assert.equal(compared, 200); assert.deepEqual(result.evaluatedListingIds, rows.map(row => row.id));
    assert.deepEqual(result.excludedListingIds, []);
});
test("a detail accounting failure stops scheduling and waits for already-started validations before returning", async () => {
    const started: string[] = [], completed: string[] = [], rows = Array.from({ length: 12 }, (_, i) => listing(i + 1, 100 + i));
    const { evaluate } = fixture(rows, undefined, { details: async (listingId: string) => {
        started.push(listingId);
        if (listingId === id(2)) throw new EbayBudgetError("provider accounting stopped");
        await new Promise<void>(resolve => setImmediate(resolve)); completed.push(listingId); return rows.find(row => row.id === listingId)!;
    }, select: async () => assert.fail("a provider failure must stop paid selection") });
    await assert.rejects(evaluate(request(rows.map(row => row.id))), /accounting stopped/);
    assert.equal(started.length, 4); assert.equal(completed.length, 3);
});

const sale = (extra: Record<string, unknown> = {}) => ({ id: 1, title: "1999 Mewtwo 10/102 Base Set Unlimited Holo PSA 8", price: 200, currency: "USD",
    sale_type: "fixed_price", grader: "PSA", grade: "8", grade_qualifier: null, variant: "Holofoil", attribution: "exact", sold_at: "2026-11-25",
    listing_url: "https://www.ebay.com/itm/120000000001", ...extra });
test("recorded sales exclude mixed attribution, currencies, premium tiers and unknown accepted prices", () => {
    const group = { grader: "PSA" as const, grade: "8" };
    for (const edit of [{ attribution: "shared" }, { currency: "EUR" }, { sale_type: null }, { grade_qualifier: "Pristine" }, { grader: "CGC" },
        { grade: "9" }, { price: 1e300 }, { sold_at: "2020-01-01" }, { listing_url: "https://evil.test/itm/120000000001" }, { title: "1999 Mewtwo 10/130 Unlimited Holo PSA 8" },
        { title: "1999 Mewtwo 10/102 Base Set Unlimited Holo CGC 8" }, { title: "1999 Dark Mewtwo 10/102 Base Set Unlimited Holo PSA 8" },
        { title: "1999 Mewtwo 10/102 1st Edition Holo PSA 8" }]) assert.equal(parseDealSales({ data: [sale(edit)] }, group, criteria, at), null);
    const parsed = parseDealSales({ data: [sale(), sale({ id: 2, price: 240, sale_type: "best_offer_accepted" })] }, group, criteria, at)!;
    assert.equal(parsed.median, 220); assert.equal(parsed.sampleSize, 2); assert.equal(parsed.basis, "recorded-sales");
    assert.match(parsed.note, /not this certified grade/); assert.equal(parsed.condition, null);
});
test("a raw search fetches raw sales once per printing with one catalog lookup", async () => {
    const calls: string[] = [];
    let catalogCalls = 0;
    const rows = await loadDealMarketComparisons(criteria, [review(listing(), 8), review(listing(2), 9), review(listing(3), 8)], undefined, {
        catalog: async () => { catalogCalls++; return { status: "matched", truncated: false, candidates: [{ catalogId: "pkmnprices-123", provider: "PKMNPrices", name: "Mewtwo", number: "10/102", set: "Base Set",
            year: null, finishes: ["holo"], edition: "unlimited", sourceUrl: "https://api.pkmnprices.com/v1/cards/123" }] }; },
        get: async (path: string) => { calls.push(path); const q = new URLSearchParams(path.split("?")[1]);
            return { data: [sale({ grader: q.get("grader"), grade: q.get("grade"), title: `1999 Mewtwo 10/102 Base Set Unlimited Holo ${q.get("grader") ?? ""} ${q.get("grade") ?? ""}` })] }; }, now: () => new Date(at),
    });
    assert.equal(catalogCalls, 1); assert.equal(calls.length, 1); assert(calls.every(path => path.includes("/cards/123/") && path.includes("limit=8")));
    assert.deepEqual(rows.map(row => [row.grader, row.grade]), [["raw", null]]);
    assert.ok(rows.every(row => row.applicability === "reference-only" && row.identity.edition === "unlimited" && row.attribution === "exact"));
    assert.match(rows[0]!.label, /condition unverified/);
});
test("unresolved finish or edition never triggers catalog or sold research", async () => {
    const deps: any = { catalog: async () => assert.fail("ambiguous identity started catalog research"), get: async () => assert.fail(), now: () => new Date(at) };
    assert.deepEqual(await loadDealMarketComparisons({ ...criteria, edition: "any" }, [{ ...review(listing()), resolvedIdentity: [] }], undefined, deps), []);
    assert.deepEqual(await loadDealMarketComparisons({ ...criteria, finish: "any" }, [review(listing())], undefined, deps), []);
});

test("a card from a one-edition set is priced without its edition being named; an early promo or two-edition set is not", async () => {
    const run = async (set: string) => {
        const card = { ...catalogCard(undefined), candidates: [{ ...catalogCard().candidates[0]!, set, edition: undefined }] };
        const results = await loadDealMarketComparisons({ ...criteria, set, year: 0, edition: "any" }, [{ ...review(listing()), resolvedIdentity: [] }], undefined, {
            catalog: async query => { assert.equal(query.edition, "unlimited"); return card; }, now: () => new Date(at),
            get: async () => ({ data: [sale({ grader: null, grade: null, title: `Mewtwo 10/102 ${set} Holo` })] }) });
        return results.map(row => [row.identity.set, row.identity.edition, row.sampleSize]);
    };
    assert.deepEqual(await run("Obsidian Flames"), [["Obsidian Flames", "unlimited", 1]]);
    assert.deepEqual(await run("Wizards Black Star Promos"), []);
    assert.deepEqual(await run("Jungle"), []);
});

test("a raw search never pulls graded sales for its photo estimates", async () => {
    const assessment = review(listing(), 8), calls: string[] = [];
    assessment.conditionAssessment!.cgcGrade = 8.5;
    await loadDealMarketComparisons(criteria, [assessment], undefined, {
        catalog: async () => catalogCard(), get: async (path: string) => { calls.push(path); return soldPage(path); }, now: () => new Date(at),
    });
    assert.deepEqual(calls.map(path => new URLSearchParams(path.split("?")[1]).get("grader")), [null]);
});

test("recent sales are returned for display but never sent to the deal picker", async () => {
    const order: string[] = [], context = parseDealSales({ data: [sale()] }, { grader: "PSA", grade: "8" }, criteria, at)!;
    const f = fixture(undefined, undefined, {
        market: async (_criteria: unknown, reviews: ListingReview[]) => {
            order.push("market"); assert.deepEqual(reviews.map(value => value.conditionAssessment!.grade), [6, 8]); return [context];
        },
        select: async (request: any) => {
            order.push("select"); const prompt = JSON.parse(request.prompt);
            assert.deepEqual(order, ["market", "select"]);
            assert.equal(prompt.recordedSales, undefined, "sales are context for the buyer, not ranking input");
            assert.equal(prompt.asOfDate, undefined);
            assert.ok(prompt.candidates.every((candidate: any) => candidate.gradeBasis === "photo estimate"));
            return { picks: [pick(id(2), "quality-for-price", id(1))] };
        },
    });
    const result = await f.evaluate(request());
    assert.equal(result.status, "complete"); assert.deepEqual(result.marketComparisons, [context]);
    assert.doesNotMatch(result.recommendations[0]!.reason, /worth|median|certified|profit/);
});

test("an exhausted optional research budget still returns the current offers", async () => {
    const f = fixture(undefined, undefined, { market: async () => { throw new PriceResearchBudgetError("Research limit reached", "LIMIT"); } });
    const result = await f.evaluate(request());
    assert.equal(result.status, "complete");
    assert.ok(result.recommendations.length);
    assert.match(result.notice, /context is unavailable/);
});

test("unavailable optional price data still permits the one current-listing comparison", async () => {
    let compared = 0;
    const f = fixture(undefined, undefined, {
        market: async () => { throw new Error("Price provider unavailable"); },
        select: async (request: any) => {
            compared++; assert.equal(JSON.parse(request.prompt).recordedSales, undefined);
            return { picks: [pick(id(2), "quality-for-price", id(1))] };
        },
    });
    const result = await f.evaluate(request());
    assert.equal(compared, 1); assert.equal(result.status, "complete"); assert.match(result.notice, /context is unavailable/);
});

const catalogCard = (edition = "unlimited", cardId = 123) => ({ status: "matched" as const, truncated: false, candidates: [{ catalogId: `pkmnprices-${cardId}`, provider: "PKMNPrices" as const,
    name: "Mewtwo", number: "10/102", set: "Base Set", year: null, finishes: ["holo" as const], edition: edition as "unlimited" | "first-edition" | "shadowless",
    sourceUrl: `https://api.pkmnprices.com/v1/cards/${cardId}` }] });
const soldPage = (path: string, edition = "Unlimited") => {
    const query = new URLSearchParams(path.split("?")[1]);
    return { data: [sale({ grader: query.get("grader"), grade: query.get("grade"),
        title: `1999 Mewtwo 10/102 Base Set ${edition} Holo ${query.get("grader") ?? ""} ${query.get("grade") ?? ""}` })] };
};

test("certified price context binds the exact company and grade, including CGC half grades", async () => {
    for (const grader of ["PSA", "CGC"] as const) {
        const exact = { ...criteria, grader, grade: grader === "CGC" ? "8.5" : "8" }, calls: string[] = [];
        const values = await loadDealMarketComparisons(exact, [review(listing()), review(listing(2))], undefined, {
            catalog: async () => catalogCard(), get: async (path: string) => { calls.push(path); return soldPage(path); }, now: () => new Date(at),
        });
        assert.equal(calls.length, 1); assert.equal(values.length, 1);
        assert.equal(values[0]!.grader, grader); assert.equal(values[0]!.grade, exact.grade);
        assert.equal(values[0]!.applicability, "certified-grade");
    }
    const wrongCompany = parseDealSales({ data: [sale()] }, { grader: "PSA", grade: "8" }, { ...criteria, grader: "CGC", grade: "8" }, at)!;
    assert.equal(wrongCompany.applicability, "reference-only");
});

test("an unrestricted edition uses accepted photographed editions and researches each printing only once", async () => {
    const reviews = [review(listing()), review(listing(2)), review(listing(3))], catalogCalls: string[] = [], calls: string[] = [];
    reviews.forEach((value, index) => { value.resolvedIdentity = [{ field: "edition", value: index === 1 ? "1st Edition" : "Unlimited", source: "photo", photoIndices: [1], evidence: "Visible edition region", sellerCorrections: [] }]; });
    const values = await loadDealMarketComparisons({ ...criteria, edition: "any" }, reviews, undefined, {
        catalog: async (query: any) => { catalogCalls.push(query.edition); return catalogCard(query.edition, query.edition === "unlimited" ? 123 : 124); },
        get: async (path: string) => { calls.push(path); return soldPage(path, path.includes("/124/") ? "1st Edition" : "Unlimited"); }, now: () => new Date(at),
    });
    // Base Set's 1st Edition is priced on the catalog's Shadowless record.
    assert.deepEqual(catalogCalls, ["unlimited", "shadowless"]); assert.equal(calls.length, 2); assert.equal(values.length, 2);
    assert.deepEqual([...new Set(values.map(value => value.identity.edition))], ["unlimited", "first-edition"]);
});

test("a failed sold request leaves no context; a deadline stops scheduling after accepted work settles", async () => {
    const calls: string[] = [];
    const values = await loadDealMarketComparisons(criteria, [review(listing())], undefined, {
        catalog: async () => catalogCard(), get: async (path: string) => { calls.push(path); throw Error("Sales unavailable"); }, now: () => new Date(at),
    });
    assert.equal(calls.length, 1); assert.deepEqual(values, []);
    const deadline = new AbortController(); let settled = false, requests = 0;
    const partial = await loadDealMarketComparisons(criteria, [review(listing())], deadline.signal, {
        catalog: async () => catalogCard(), get: async (path: string) => { requests++; deadline.abort(new DOMException("Context deadline", "TimeoutError"));
            await Promise.resolve(); settled = true; return soldPage(path); }, now: () => new Date(at),
    });
    assert(settled); assert.equal(requests, 1); assert.deepEqual(partial.map(value => value.grader), ["raw"]);
});

test("a $420.63 grade 4 cannot beat the same-printing $406.98 grade 5 because seller feedback differs by 0.1 percent", async () => {
    const rows = [listing(1, 420.63), listing(2, 406.98)];
    rows[0]!.seller = { username: "totalvirus", feedbackPercentage: 100, feedbackScore: 17 };
    rows[1]!.seller = { username: "relic_auctions", feedbackPercentage: 99.9, feedbackScore: 6016 };
    let calls = 0;
    const accepted = { picks: [pick(id(1), "quality-for-price", id(2))] }, before = JSON.stringify(accepted);
    const f = fixture(rows, [4, 5], { select: async (request: any) => {
        calls++; const candidates = JSON.parse(request.prompt).candidates;
        assert.equal(candidates.length, 2, "The cheaper/higher-grade safeguard must retain the entire context");
        assert.equal(candidates[0].winnerEligible, false);
        assert.equal(candidates[0].strongerLowerPricedListingId, id(2));
        assert.equal(candidates[1].winnerEligible, true);
        assert.match(request.instructions, /Do not grade the cards again/);
        return accepted;
    } });
    for (const saved of f.reviews.values()) { saved.conditionAssessment!.condition = "moderately-played"; saved.identityAnalysis = "full-photo-assessment"; }
    const ranked = await f.evaluate(request());
    assert.deepEqual(ranked.recommendations.map(row => row.listingId), [id(2), id(1)]);
    assert.equal(calls, 1, "Invalid accepted decisions must not trigger another paid judgment");
    assert.equal(JSON.stringify(accepted), before, "Retain the original model response rather than silently replacing its winner");
});

test("raw picks separate short buyer copy from detailed comparison evidence", async () => {
    const rows = [listing(1, 420.63), listing(2, 406.98)];
    rows[0]!.seller = { username: "totalvirus", feedbackPercentage: 100, feedbackScore: 17 };
    rows[1]!.seller = { username: "relic_auctions", feedbackPercentage: 99.9, feedbackScore: 6016 };
    const f = fixture(rows, [4, 5]);
    for (const saved of f.reviews.values()) {
        const assessment = saved.conditionAssessment!;
        assessment.condition = "moderately-played";
        assessment.summary = "AI confidence medium. Reflections might hide scratches. Possibly worth $999.";
        assessment.findings.push({ area: "surface", severity: "unassessable", photoIndices: [1], detail: "Glare may obscure the surface." });
    }
    f.reviews.get(id(1))!.conditionAssessment!.findings[0]!.severity = "major";
    const result = await f.evaluate(request());
    const [best, second] = result.recommendations;
    assert.equal(best!.headline, "Moderately played with worn edges for $406.98 delivered.");
    assert.deepEqual(best!.points, ["Front and back both shown"]);
    assert.equal(best!.difference, undefined);
    assert.equal(second!.difference, "More edge wear");
    for (const row of result.recommendations) {
        assert.ok(row.headline!.length <= 70 && row.points!.length <= 3 && row.points!.every(point => point.length <= 48));
        assert.doesNotMatch([row.headline, ...row.points!, row.difference].join(" "), /\b(?:AI|confidence|glare|reflections?|may|might|possibly|cheapest|another|checks)\b|999/i);
    }
    assert.match(result.recommendations[0]!.reason, PHOTO_GRADES_SHOWN ? /^Our photo grade is higher \(PSA 5 versus PSA 4\) for \$13\.65 less than another reviewed copy .*\$420\.63 delivered/ : /^Cleaner in its photos for \$13\.65 less than another reviewed copy \(moderately played, \$420\.63 delivered/);
    assert.doesNotMatch(result.recommendations[0]!.reason, /worth|profit|resale|guarantee/i);
});

test("different photographed editions are never treated as the same-printing cheaper alternative", async () => {
    const rows = [listing(1, 420.63), listing(2, 406.98)], anyEdition = { ...criteria, edition: "any" as const };
    rows[0]!.title = "1999 Mewtwo 10/102 Base Set 1st Edition Holo";
    rows[0]!.aspects.Edition = "1st Edition";
    let eligibility: boolean[] = [];
    const f = fixture(rows, [4, 5], {
        context: async (_search: string, listingId: string) => ({ criteria: anyEdition, review: f.reviews.get(listingId)! }),
        select: async (request: any) => { eligibility = JSON.parse(request.prompt).candidates.map((value: any) => value.winnerEligible);
            return { picks: [pick(id(2), "quality-for-price", id(1))] }; },
    });
    for (const [listingId, saved] of f.reviews) {
        saved.conditionAssessment!.condition = "moderately-played";
        saved.resolvedIdentity = [{ field: "edition", value: listingId === id(1) ? "1st Edition" : "Unlimited", source: "photo", photoIndices: [1], evidence: "Visible edition region", sellerCorrections: [] }];
    }
    assert.equal((await f.evaluate({ ...request(), criteria: anyEdition })).status, "complete");
    assert.deepEqual(eligibility, [true, true]);
});

test("at equal grade estimates the cheaper copy leads, even when the pricier one shows less wear in one area", async () => {
    for (const lessWear of [false, true]) {
        const f = fixture(undefined, [8, 8]);
        if (lessWear) f.reviews.get(id(2))!.conditionAssessment!.findings[0] = { area: "edges", detail: "No visible edge whitening", photoIndices: [2], severity: "none-visible" };
        const result = await f.evaluate(request());
        assert.equal(result.recommendations[0]!.listingId, id(1), "the grades already account for the wear");
        assert.match(result.recommendations[0]!.reason, /\$100\.00 delivered/);
    }
});

test("opposite supported PSA and CGC ordering leaves the final choice to AI and explains both estimates", async () => {
    for (const winner of [1, 2]) {
        let decisions = 0;
        const f = fixture([listing(1, 180), listing(2, 100)], [8, 9], { select: async (request: any) => {
            decisions++;
            const candidates = JSON.parse(request.prompt).candidates;
            assert.deepEqual(candidates.map((candidate: any) => candidate.winnerEligible), [true, true]);
            assert.match(request.instructions, /same full-photo assessment/);
            assert.match(request.instructions, /Do not average them or invent a missing company estimate/);
            assert.deepEqual(candidates.map((candidate: any) => [candidate.condition.psaEstimatedGrade, candidate.condition.cgcEstimatedGrade]), [[8, 9], [9, 8.5]]);
            return { picks: [pick(id(winner), "quality-for-price", id(winner === 1 ? 2 : 1))] };
        } });
        for (const saved of f.reviews.values()) saved.identityAnalysis = "full-photo-assessment";
        f.reviews.get(id(1))!.conditionAssessment!.cgcGrade = 9;
        f.reviews.get(id(2))!.conditionAssessment!.cgcGrade = 8.5;
        const result = await f.evaluate(request());
        assert.equal(decisions, 1); assert.equal(result.recommendations[0]!.listingId, id(winner));
        assert.match(result.recommendations[0]!.reason, winner === 1
            ? PHOTO_GRADES_SHOWN ? /^Our photo grade is higher \(CGC 9 versus CGC 8\.5\), but lower for PSA \(8 versus 9\) for \$80\.00 more/ : /^Cleaner in its photos for \$80\.00 more/
            : PHOTO_GRADES_SHOWN ? /^Our photo grade is higher \(PSA 9 versus PSA 8\), but lower for CGC \(8\.5 versus 9\) for \$80\.00 less/ : /^Cleaner in its photos for \$80\.00 less/);
    }
});

test("a supported CGC improvement can be a distinct upgrade despite a lower PSA estimate", async () => {
    const f = fixture([listing(1, 100), listing(2, 180)], [9, 8], { select: async () => ({ picks: [
        pick(id(1), "quality-for-price", id(2)), pick(id(2), "cleaner-copy", id(1)),
    ] }) });
    for (const saved of f.reviews.values()) saved.identityAnalysis = "full-photo-assessment";
    f.reviews.get(id(1))!.conditionAssessment!.cgcGrade = 8;
    f.reviews.get(id(2))!.conditionAssessment!.cgcGrade = 8.5;
    const result = await f.evaluate(request());
    assert.deepEqual(result.recommendations.map(candidate => candidate.listingId), [id(1), id(2)]);
    assert.equal(result.omittedAlternativeCount, 0);
    assert.match(result.recommendations[1]!.reason, PHOTO_GRADES_SHOWN ? /^Our photo grade is higher \(CGC 8\.5 versus CGC 8\), but lower for PSA \(8 versus 9\)/ : /^Cleaner in its photos for/);
    f.reviews.get(id(2))!.conditionAssessment!.condition = "lightly-played";
    const worseCondition = await f.evaluate(request());
    assert.deepEqual(worseCondition.recommendations.map(candidate => candidate.listingId), [id(1), id(2)]);
    assert.equal(worseCondition.omittedAlternativeCount, 0, "An unsupported upgrade label is soft; the valid copy remains");
});

test("missing legacy CGC evidence is neither invented nor ordered against a current CGC assessment", async () => {
    const f = fixture([listing(1, 180), listing(2, 100)], [8, 9], { select: async (request: any) => {
        const candidates = JSON.parse(request.prompt).candidates;
        assert.deepEqual(candidates.map((candidate: any) => candidate.winnerEligible), [true, true]);
        assert.equal(candidates[0].condition.cgcEstimatedGrade, undefined);
        return { picks: [pick(id(2), "quality-for-price", id(1))] };
    } });
    delete f.reviews.get(id(1))!.conditionAssessment!.cgcGrade;
    f.reviews.get(id(2))!.identityAnalysis = "full-photo-assessment";
    assert.equal((await f.evaluate(request())).status, "complete");
});

test("legacy single-grade reasons retain the generic estimate label", async () => {
    const f = fixture();
    for (const saved of f.reviews.values()) delete saved.conditionAssessment!.cgcGrade;
    const result = await f.evaluate(request());
    assert.match(result.recommendations[0]!.reason, PHOTO_GRADES_SHOWN ? /^Our photo grade is higher \(8\/10 versus 6\/10\)/ : /^A better condition \(near mint versus lightly played\)/);
    assert.doesNotMatch(result.recommendations[0]!.reason, /PSA|CGC/);
});

test("a single supported listing explains its complete condition summary without manufacturing a bargain", async () => {
    const f = fixture([listing()], [8]);
    f.reviews.get(id(1))!.conditionAssessment!.summary = "Well-centered front and intact corners, with minor whitening along the back edge.";
    const result = await f.evaluate(request([id(1)]));
    assert.match(result.recommendations[0]!.reason, /^Little visible edge whitening\..*\$100\.00 delivered/);
    assert.doesNotMatch(result.recommendations[0]!.reason, /Exact card supported|worth|profit|less than|below market/);
    f.reviews.get(id(1))!.conditionAssessment!.summary = "Worth $600 with guaranteed profit.";
    const safe = await f.evaluate(request([id(1)]));
    assert.match(safe.recommendations[0]!.reason, /^Little visible edge whitening\./);
    assert.doesNotMatch(safe.recommendations[0]!.reason, /\$600|worth|profit|guarantee/i);
});

test("a requested edition alone is not evidence that two photographed editions are equal", async () => {
    let eligibility: boolean[] = [];
    const f = fixture([listing(1, 420.63), listing(2, 406.98)], [4, 5], {
        select: async (request: any) => { eligibility = JSON.parse(request.prompt).candidates.map((value: any) => value.winnerEligible);
            return { picks: [pick(id(2), "quality-for-price", id(1))] }; },
    });
    for (const saved of f.reviews.values()) { saved.resolvedIdentity = []; saved.conditionAssessment!.condition = "moderately-played"; }
    assert.equal((await f.evaluate(request())).status, "complete");
    assert.deepEqual(eligibility, [true, true], "Do not use the desired Unlimited edition as photographed proof");
});


test("five matching copies remain ranked after their stronger cheaper counterpart", async () => {
    const rows = Array.from({ length: 5 }, (_, i) => listing(i + 1, 100 + i * 10));
    const f = fixture(rows, [9, 8, 7, 6, 5], { select: async (body: any) => {
        assert.equal(body.schema.properties.picks.minItems, 1);
        assert.equal(body.schema.properties.picks.maxItems, 5);
        return { picks: rows.map((row, i) => pick(row.id, "quality-for-price", i ? id(1) : id(2))) };
    } });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.equal(result.recommendations.length, 5);
    assert.equal(result.omittedAlternativeCount, 0);
    assert.equal(result.recommendations[0]!.listingId, id(1));
});


test("first pick with unassessable, out-of-range or unusable citation retains supported condition", async () => {
    for (const findingIndex of [3, 99, 4]) {
        const f = fixture([listing()], [8], { select: async (request: any) => {
            assert.match(request.instructions, /Never cite an unassessable finding/);
            return { picks: [pick(id(1), "bad-label", null, findingIndex)] };
        } });
        f.reviews.get(id(1))!.conditionAssessment!.findings.push(
            { area: "surface", severity: "unassessable", detail: "Glare hides the holo", photoIndices: [1] },
            { area: "front", severity: "minor", detail: "Estimated PSA 8", photoIndices: [1] });
        const result = await f.evaluate(request([id(1)]));
        assert.equal(result.recommendations[0]!.listingId, id(1));
        assert.equal(result.recommendations[0]!.label, "best-overall");
        assert.match(result.recommendations[0]!.reason, /Little visible edge whitening/);
        assert.doesNotMatch(result.recommendations[0]!.reason, /glare|visibility uncertainty/i);
        assert.doesNotMatch(result.recommendations[0]!.reason, /Glare hides/);
    }
});
test("invalid first pick promotes next valid pick and duplicates are omitted", async () => {
    for (const first of [id(99), id(1)]) {
        const f = fixture([listing(1, 200), listing(2, 100)], [6, 8], { select: async () => ({ picks: [
            pick(first, "quality-for-price", id(2)), pick(id(2), "lower-total", first), pick(id(2))] }) });
        const result = await f.evaluate(request());
        assert.deepEqual(result.recommendations.map(row => [row.listingId, row.label]), [[id(2), "best-overall"], [id(1), "good-deal"]]);
        assert.equal(result.omittedAlternativeCount, first === id(99) ? 2 : 1);
    }
});

test("a new identity conflict removes a finalist even if the grade and findings did not change", async () => {
    const rows = [listing(1, 19), listing(2, 20)];
    const f = fixture(rows, [7, 7], {
        rawBands: [], verifyEnabled: true,
        verify: async ({ listingId }: { listingId: string }) => {
            const old = f.reviews.get(listingId)!;
            return listingId === id(1) ? { ...old, eligibleForComparison: false, verdict: "conflicting-evidence" as const,
                identityStatus: "conflicting" as const, identityTriage: "rejected" as const } : old;
        },
    });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.verifiedReviews?.map(r => r.listingId), [id(1)]);
    assert.deepEqual(result.recommendations.map(p => p.listingId), [id(2)]);
    assert.deepEqual(result.excludedListingIds, [id(1)]);
});

test("a stricter second-opinion grade on a top pick replaces the first grade and the picks are chosen again", async () => {
    const rows = [listing(1, 100), listing(2, 180)];
    let selects = 0, corrected: ListingReview | undefined;
    const f = fixture(rows, [6, 8], {
        verifyEnabled: true,
        select: async () => { selects++; return { picks: [pick(id(2), "quality-for-price", id(1)), pick(id(1), "lower-total", id(2))] }; },
        verify: async (input: { listingId: string }) => input.listingId === id(2) ? corrected! : f.reviews.get(input.listingId)! });
    const first = f.reviews.get(id(2))!;
    corrected = { ...first, conditionAssessment: { ...first.conditionAssessment!, condition: "lightly-played", grade: 5, cgcGrade: 5 } };
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.equal(selects, 2, "picks are chosen again from the corrected pool");
    assert.equal(result.recommendations[0]!.listingId, id(1), "the cheaper copy with the better corrected grade now leads");
    assert.deepEqual(result.verifiedReviews?.map(review => [review.listingId, review.conditionAssessment?.grade]), [[id(2), 5]]);
    assert.equal(result.evidence.find(row => row.listingId === id(2))!.key, dealEvidenceKey(corrected));
});

test("a failed enabled second-opinion check retains supported picks and reports the gap", async () => {
    const rows = [listing(1, 100), listing(2, 180)];
    let selects = 0, verified = 0;
    const f = fixture(rows, [6, 8], { verifyEnabled: true, select: async () => { selects++; return { picks: [pick(id(2), "quality-for-price", id(1))] }; },
        verify: async () => { verified++; throw new Error("Provider unavailable"); } });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.ok(verified > 0); assert.equal(result.verificationLimited, true);
    assert.equal(selects, 1); assert.equal(result.recommendations[0]!.listingId, id(2)); assert.equal(result.verifiedReviews, undefined);
});

test("at equal grades the cheaper copy of the same printing is ranked first", async () => {
    const rows = [listing(1, 235.99), listing(2, 195.23)];
    const f = fixture(rows, [6, 6], { select: async () => ({ picks: [pick(id(1), "quality-for-price", id(2)), pick(id(2), "quality-for-price", id(1))] }) });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(row => row.listingId), [id(2), id(1)]);
});

test("outside Base Set, a clearly photographed edition stamp lets equal grades rank the cheaper copy first", async () => {
    for (const [pricierStamp, expected] of [["absent", [id(2), id(1)]], ["unreadable", [id(1), id(2)]]] as const) {
        const rows = [listing(1, 235.99), listing(2, 195.23)];
        const f = fixture(rows, [6, 6], { select: async () => ({ picks: [pick(id(1), "quality-for-price", id(2)), pick(id(2), "quality-for-price", id(1))] }) });
        for (const [listingId, stamp] of [[id(1), pricierStamp], [id(2), "absent"]] as const) {
            const copy = f.reviews.get(listingId)!;
            copy.printingStatus = "not-required"; copy.resolvedIdentity = [];
            copy.printingAssessment = { release: "other", edition: null, confidence: "medium",
                observations: [...clearStampArea().observations, { feature: "edition-stamp", value: stamp, photoIndices: [1], evidence: `Edition stamp ${stamp}` }] } as any;
        }
        const result = await f.evaluate(request(rows.map(row => row.id)));
        assert.deepEqual(result.recommendations.map(row => row.listingId), expected, pricierStamp);
    }
});

test("every final pick gets exactly one second opinion, including copies that move into the picks", async () => {
    const rows = [listing(1, 100), listing(2, 180), listing(3, 150)];
    const verified: string[] = [];
    let round = 0;
    const f = fixture(rows, [6, 8, 7], {
        verifyEnabled: true,
        select: async () => (++round === 1 ? { picks: [pick(id(2), "quality-for-price", id(1))] } : { picks: [pick(id(3), "quality-for-price", id(2))] }),
        verify: async (input: { listingId: string }) => {
            verified.push(input.listingId);
            const review = f.reviews.get(input.listingId)!;
            return input.listingId === id(2) ? { ...review, conditionAssessment: { ...review.conditionAssessment!, grade: 5, cgcGrade: 5, condition: "lightly-played" } } : review;
        } });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.equal(new Set(verified).size, verified.length, "no copy is checked twice");
    assert.ok(result.recommendations.every(row => verified.includes(row.listingId)), "every final pick had a second opinion");
});

test("a fresh eBay check with identical terms keeps an earlier graded offer in the comparison", async () => {
    const f = fixture([listing()], [8]);
    f.reviews.get(id(1))!.refreshedTerms!.checkedAt = "2026-11-27T18:46:00Z";
    f.rows[0]!.retrievedAt = at;
    assert.deepEqual((await f.evaluate(request([id(1)]))).evaluatedListingIds, [id(1)]);
    f.rows[0]!.retrievedAt = "2026-11-27T18:51:00Z";
    assert.deepEqual((await f.evaluate(request([id(1)]))).evaluatedListingIds, []);
});
test("an eBay rate limit cannot turn a partially refreshed pool into a best deal", async () => {
    const f = fixture(undefined, undefined, { details: async (listingId: string) => {
        if (listingId === id(2)) throw new EbayError("Too many requests", 429);
        return listing();
    }, select: async () => assert.fail("ranking an incomplete pool") });
    await assert.rejects(f.evaluate(request()), EbayError);
});

test("a search that leaves condition out gets the same comparison key as the parsed search (any condition)", async () => {
    const { dealCriteriaKey } = await import("../../shared/deals.ts");
    // A request that leaves condition out means "any", in the comparison's key as in the search itself.
    assert.equal(dealCriteriaKey({ name: "Mew", grader: "raw" } as never), dealCriteriaKey(parseCardSearch({ name: "Mew" })));
});

for (const [name, note] of [
    ["bend prevention", "Safe Delivery: Shipped in a PWE or bubble mailer to prevent bending"],
    ["cardboard tape", "Ground Advantage Cards: Top-loaded, taped between two pieces of cardboard, sent in bubble mailer"],
] as const) test("[critical:packing] Zapdos shipping " + name + " cannot veto a good copy or excuse real damage", async () => {
    const row = listing();
    for (const suffix of ["", ", card has a crease", ", tape on back of card"]) {
        const f = fixture([row], [7], { finalist: async () => ({ ...row, retrievedAt: at, conditionNotes: ["Seller description: " + note + suffix] }),
            select: async () => ({ picks: [pick(row.id, "only-reviewed-match")] }) });
        assert.equal((await f.evaluate(request([row.id]))).recommendations.length, suffix ? 0 : 1, note + suffix);
    }
});

test("Zapdos replaces two lost finalists only after verifying backup prices and evidence", async () => {
    const rows = Array.from({length: 8}, (_, i) => listing(i + 1, 100 + i * 10));
    const checked: string[] = [];
    const f = fixture(rows, rows.map(() => 8), {
        finalist: async (id: string) => {
            checked.push(id);
            const i = rows.findIndex(row => row.id === id);
            const row = { ...rows[i]!, retrievedAt: at };
            if (i === 0 || i === 5) row.conditionNotes = ["Card has a crease"];
            if (i === 1) row.price = 999;
            return row;
        },
        select: async () => ({ picks: rows.slice(0,5).map((row,i) => pick(row.id, "quality-for-price", rows[(i+1)%5]!.id)) }),
    });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(p => p.listingId), [2,3,4,6,7].map(i => rows[i]!.id));
    assert.match(result.recommendations[0]!.headline!, /\$120\.00 delivered/);
    assert.equal(result.recommendations[0]!.difference, undefined);
    assert.ok(result.recommendations.slice(1).every(p => p.difference === "Same condition rating"));
    assert.equal(checked.length, new Set(checked).size);
    assert.deepEqual(new Set(result.excludedListingIds), new Set([0,1,5].map(i => rows[i]!.id)));
});

test("a failed cheap finalist cannot reappear as the cheapest passing comparison", async () => {
    const rows = [listing(1, 9), listing(2, 17)];
    const f = fixture(rows, [4, 6], { finalist: async (id: string) => {
        const row = rows.find(item => item.id === id)!;
        return { ...row, retrievedAt: at, conditionNotes: id === rows[0]!.id ? ["Tape on back of card"] : [] };
    } });
    const result = await f.evaluate(request());
    assert.deepEqual(result.recommendations.map(p => p.listingId), [id(2)]);
    assert.deepEqual(result.evaluatedListingIds, [id(2)]);
    assert.deepEqual(result.evidence.map(e => e.listingId), [id(2)]);
    assert.deepEqual(result.excludedListingIds, [id(1)]);
});

test("a fourth verified backup fills a vacancy after two sold offers and changed shipping", async () => {
    const rows = Array.from({ length: 10 }, (_, i) => listing(i + 1, 20 + i));
    const checked: string[] = [];
    const f = fixture(rows, rows.map(() => 7), {
        finalist: async (listingId: string) => {
            const i = rows.findIndex(row => row.id === listingId);
            checked.push(listingId);
            const row = { ...rows[i]!, retrievedAt: at };
            if ([4,5,7].includes(i)) row.availability = "UNAVAILABLE";
            if (i === 6) row.shipping = 14;
            return row;
        },
        select: async () => ({ picks: rows.slice(0, 5).map((row,i) => pick(row.id, "quality-for-price", rows[(i+1)%5]!.id)) }),
    });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(p => p.listingId), [1,2,3,4,9].map(id));
    assert.equal(checked.length, 9);
    assert.equal(result.recommendations[4]!.total, 28);
    assert.deepEqual(new Set(result.excludedListingIds), new Set([5,6,7,8].map(id)));
});

test("[critical:rawDisclosure] raw seller HTML keeps card defects separate from packing and policies", async () => {
    const row = listing();
    const checks = [
        ["<p>Card has a crease, no returns.</p>", 0], ["No dents, visible crease on back.", 0], ["No returns, card has a crease.", 0],
        ["Card has a crease, shipped in a sleeve.", 0], ["Sleeve is creased, card is clean", 1],
        ["No returns for cards damaged in transit", 1], ["No returns for creases during shipping", 1],
        ["Visible crease if held to light", 0], ["<p>Small peel on the card edge</p>", 0],
        ["Card is in LP condition with light signs of whitening/wear and light lifting on corners", 0],
        ["Corner lifting", 0], ["No lifting on corners", 1], ["Sticker lifting on holder", 1],
        // Haunter's lower edge and Dragonite's water damage can be disclosed without a crease.
        ["Back: paper loss along the bottom edge", 0], ["Visible paper loss on the lower right corner", 0],
        ["Card has waterlog damage", 0], ["No paper loss on the card", 1],
        ["Paper loss on the outer packaging", 1], ["Check the edges for paper loss", 1],
        ["Check for paper loss, small tear on the back", 0], ["No signs of waterlog damage", 1],
        // Fossil Hypno: the attack box is part of the card, unlike a shipping box.
        ["Front: several spots of surface/ink loss on the left side of the attack box, scratches on the holo", 0],
        ["Visible ink loss along the back edge", 0], ["Surface loss in the text box", 0],
        ["No ink loss on the back", 1], ["Check the front for surface loss", 1],
        ["Ink loss on the shipping box", 1], ["Possible surface loss on the sleeve", 1],
        // Kabutops $10.36: "See Description" led to a standalone damage disclosure.
        ["<p>Damaged</p>", 0], ["DMG", 0], ["This card is damaged", 0],
        ["The packaging is damaged", 1], ["The card is not damaged", 1],
        ["Damaged or incorrect items", 1], ["If this card is damaged, contact us", 1],
        ["Rarity Rare Condition Damaged Set Team Rocket", 0], ["Condition Damaged during shipping", 1], ["Condition: DMG", 0], ["Small tear on the back", 0], ["Tearing on top left corner", 0], ["Water damage on the card", 0],
        [Array.from({length: 9}, (_,i) => "Minor scratch " + i + ". ").join("") + "Card has a crease.", 0],
        ["Crease across lower text box.", 0], ["Shipping box is creased", 1], ["No crease across the text box", 1],
        ["No dents, creases or scratches", 1], ["No returns for shipping damage.", 1],
        ["Card shipped in sleeve to prevent bending.", 1], ["Torn sleeve, card is clean", 1],
    ] as const;
    const incorrect: string[] = [];
    for (const [description, expected] of checks) {
        const f = fixture([row], [8], { finalist: async () => ({ ...row, retrievedAt: at,
            conditionNotes: sellerDescriptionNotes({ itemId: row.id, title: row.title, itemWebUrl: row.url, description }) }) });
        if ((await f.evaluate(request([row.id]))).recommendations.length !== expected) incorrect.push(description);
    }
    assert.deepEqual(incorrect, []);
});

test("a confirmed crease leads the buyer wording even with other wear and a noisy summary", async () => {
    const f = fixture([listing(1, 10.91)], [3]);
    const a = f.reviews.get(id(1))!.conditionAssessment!;
    a.condition = "damaged";
    a.summary = "Glare might hide other wear. AI confidence high.";
    a.findings.push({ area: "front", severity: "minor", detail: "A crease crosses the artwork.", photoIndices: [1] },
        { area: "surface", severity: "major", detail: "This may be a reflection.", photoIndices: [1] },
        { area: "corners", severity: "major", detail: "Heavy corner wear", photoIndices: [2] },
        { area: "back", severity: "minor", detail: "Scuff on back", photoIndices: [2] });
    const [best] = (await f.evaluate(request([id(1)]))).recommendations;
    assert.equal(best!.headline, "Damaged with a visible crease for $10.91 delivered.");
    assert.deepEqual(best!.points, ["Heavy corner wear", "Worn edges", "Light wear on the back"]);
});

test("[critical:damage] Dark Golbat and Dark Gyarados seller wear contradicts a near-mint finalist without changing its grade", async () => {
    for (const [note, reject] of [
        ["Card shows wear whitening on the back edges (top/bottom) (see pictures 4 5) - overall card is solid", true],
        ["Light surface/holo wear with minor back-edge whitening", true],
        ["This card has some edge wear around the back as well as some surface scratching", true],
        ["Edge wear and surface scratching on the holder, card looks good", false],
        ["This card has no surface scratching or edge wear", false],
        ["No whitening on back edges", false], ["Check the back and edges for whitening", false],
        ["Whitening on the sleeve edges", false], ["May have edge whitening", false],
        ["LP or MP", false], ["No creases but whitening along the edges", true],
    ] as const) {
        const rows = [listing(1, 24.99), listing(2, 23.8)];
        const f = fixture(rows, [8, 6], {
            select: async () => ({ picks: [pick(id(1)), pick(id(2))] }),
            finalist: async (key: string) => ({ ...rows.find(row => row.id === key)!, conditionNotes: ["Seller description: " + note] }),
        });
        const result = await f.evaluate(request());
        assert.equal(result.recommendations[0]?.listingId, id(reject ? 2 : 1), note);
        assert.equal(f.reviews.get(id(1))!.conditionAssessment!.condition, "near-mint");
        assert.ok(result.recommendations.some(row => row.listingId === id(2)));
    }
});

test("[critical:damage] a creased Dark Golbat at the same price as a sound copy yields its slot only after verification", async () => {
    for (const sold of [false, true]) {
        const rows = [23.80, 19.99, 19.99, 24.99, 29.99, 30.24].map((price, i) => listing(i + 1, price));
        const f = fixture(rows, [6, 5, 2, 6, 6, 7], {
            select: async () => ({ picks: [1,2,3,4,5].map(i => pick(id(i))) }),
            finalist: async (key: string) => ({ ...rows.find(row => row.id === key)!, ...(sold && key === id(2) && { price: 999 }) }),
        });
        const a = f.reviews.get(id(3))!.conditionAssessment!;
        a.condition = "damaged";
        a.findings.push({ area: "front", severity: "major", photoIndices: [1], detail: "Diagonal crease across the lower text area." });
        const result = await f.evaluate(request(rows.map(row => row.id)));
        const offered = result.recommendations.map(row => row.listingId);
        assert.equal(offered.includes(id(3)), sold);
        assert.ok(offered.includes(id(6)));
        assert.equal(offered.length, 5);
    }
});

test("Pichu: strong evidence in both estimates beats a large one-point premium across the whole pool", async () => {
    // The sixth offer is missing from the model's five. Shipping is part of the comparison.
    const rows = [117.47, 72.99, 149.99, 106.67, 98.70, 65].map((price, i) => listing(i + 1, price));
    rows[5]!.shipping = 8.95;
    const model = [1, 2, 3, 4, 5].map(i => pick(id(i)));
    const f = fixture(rows, [6, 5, 6, 5, 5, 5], { select: async () => ({ picks: model }) });
    const target = f.reviews.get(id(6))!;
    Object.assign(target.refreshedTerms!, { shipping: 8.95, total: 73.95 });
    for (const r of f.reviews.values()) {
        const a = r.conditionAssessment!;
        a.confidence = "medium";
        a.cgcGrade = r.listingId === id(2) ? 5 : a.grade! + 0.5;
        if (a.grade === 5) a.condition = "moderately-played";
        a.findings.push({ area: "corners", detail: "Small nicks", severity: "minor", photoIndices: [2] },
            { area: "surface", detail: "Visible wear", severity: r.listingId === id(2) ? "moderate" :
                r.listingId === id(3) ? "none-visible" : "minor", photoIndices: [1] });
    }
    const ids = rows.map(row => row.id);
    for (const inputs of [ids, [...ids].reverse()]) {
        const result = await f.evaluate(request(inputs));
        assert.equal(result.recommendations[0]?.listingId, target.listingId);
        assert.equal(result.recommendations[0]?.total, 73.95);
        assert.equal(new Set(result.recommendations.map(p => p.listingId)).size, 5);
    }
    assert.equal(target.conditionAssessment!.grade, 5);
    assert.equal(model[0]!.listingId, id(1));
    // Neither a weak cheap pick nor a pricier equivalent chosen first should
    // bypass the same comparison. The seller terms and evidence stay fixed.
    for (const first of [2, 3]) {
        model.unshift(...model.splice(model.findIndex(p => p.listingId === id(first)), 1));
        const result = await f.evaluate(request(ids));
        assert.equal(result.recommendations[0]!.listingId, id(6), "model led with " + first);
    }
});

test("one point does not make a bargain when the cheaper surface is worse or the better grade is well supported", async () => {
    for (const scenario of ["Jumpluff", "Slowking", "strong grade", "hidden", "limited back", "major wear", "small premium", "lower CGC", "sold"] as const) {
        const rows = [listing(1, scenario === "small premium" ? 50.63 : 71.53), listing(2, 42.83)];
        const f = fixture(rows, [7, 6], {
            select: async () => ({ picks: [pick(id(1)), pick(id(2))] }),
            finalist: async (key: string) => ({ ...rows.find(row => row.id === key)!, ...(scenario === "sold" && key === id(2) && { price: 400 }) }),
        });
        const a = f.reviews.get(id(1))!.conditionAssessment!, b = f.reviews.get(id(2))!.conditionAssessment!;
        a.condition = "near-mint";
        a.confidence = scenario === "strong grade" ? "high" : "medium";
        b.confidence = "medium";
        if (scenario === "lower CGC") b.cgcGrade = 5.5;
        if (scenario === "hidden") b.coverage.surface = false;
        if (scenario === "limited back") f.reviews.get(id(2))!.backBorderRisk = "interrupted";
        for (const c of [a,b]) c.findings.push(
            { area: "corners", severity: c === b && scenario === "major wear" ? "major" : "minor", detail: "Corner wear", photoIndices: [2] },
            { area: "surface", severity: c === b && scenario === "Slowking" ? "moderate" : "none-visible", detail: "Holo visible", photoIndices: [1] });
        const result = await f.evaluate(request());
        assert.equal(result.recommendations[0]?.listingId, id(scenario === "Jumpluff" ? 2 : 1), scenario);
        if (scenario === "sold") assert.equal(result.recommendations.length, 1);
    }
});

test("a sold first choice cannot leave a high premium unchallenged at the front", async () => {
    const rows = [40, 117.47, 73.95].map((price, i) => listing(i + 1, price));
    const f = fixture(rows, [8, 6, 5], {
        select: async () => ({ picks: rows.map(row => pick(row.id)) }),
        finalist: async (key: string) => ({ ...rows.find(row => row.id === key)!, availability: key === id(1) ? "OUT_OF_STOCK" : "ACTIVE" }),
    });
    for (const i of [2, 3]) {
        const a = f.reviews.get(id(i))!.conditionAssessment!;
        a.confidence = "medium";
        a.findings.push({ area: "corners", severity: "minor", detail: "Small nicks", photoIndices: [2] },
            { area: "surface", severity: "minor", detail: "Fine scratches", photoIndices: [1] });
    }
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(p => p.total), [73.95, 117.47]);
});

test("[critical:photoCrease] Pichu: a sound, verified copy within 10% can displace a creased bargain", async () => {
    const rows = [67.31, 72.99, 90.49, 98.70, 117.47, 120].map((price, i) => listing(i + 1, price));
    const f = fixture(rows, [2, 5, 5, 5, 6, 7], { select: async () => ({ picks: [2,3,4,5,1].map(i => pick(id(i))) }) });
    const damaged = f.reviews.get(id(1))!.conditionAssessment!;
    damaged.condition = "damaged";
    damaged.findings.push({ area: "front", severity: "major", photoIndices: [1,2], detail: "Horizontal crease across both faces." });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.equal(result.recommendations.length, 5);
    assert.ok(!result.recommendations.some(p => p.listingId === id(1)));
    assert.ok(result.recommendations.some(p => p.listingId === id(6)));
});

test("Meganium: an obscured holo cannot command a large premium on a one-point estimate alone", async () => {
    for (const [premium, hidden, wear, expected] of [
        [80, true, "none-visible", 2], [80, false, "none-visible", 1],
        [80, true, "moderate", 1], [50.63, true, "none-visible", 1],
    ] as const) {
        const rows = [listing(1, premium), listing(2, 46.03)];
        const f = fixture(rows, [6, 5], { select: async () => ({ picks: [pick(id(1), "quality-for-price", id(2))] }) });
        const a = f.reviews.get(id(1))!.conditionAssessment!, b = f.reviews.get(id(2))!.conditionAssessment!;
        a.confidence = b.confidence = "medium";
        a.cgcGrade = 6.5; b.cgcGrade = 5.5;
        b.condition = "moderately-played";
        a.coverage.surface = !hidden;
        a.findings.push({ area: "surface", severity: hidden ? "unassessable" : "none-visible",
            detail: hidden ? "Glare hides the holo" : "Holo looks clean", photoIndices: [1] });
        b.findings.push({ area: "surface", severity: wear, detail: wear === "moderate" ? "Holo scratches" : "No visible scratches", photoIndices: [1] });
        const result = await f.evaluate(request());
        assert.equal(result.recommendations[0]?.listingId, id(expected));
        assert.deepEqual([a.grade, b.grade, b.condition], [6, 5, "moderately-played"]);
    }
});

test("Kangaskhan: a visible surface wins a close price tie without changing either grade", async () => {
    for (const [price, hidden, expected] of [[7.68, true, 2], [7.68, false, 1], [8, true, 1]] as const) {
        const rows = [listing(1, 7.36), listing(2, price)];
        const f = fixture(rows, [6, 5], { select: async () => ({ picks: [pick(id(1), "quality-for-price", id(2))] }) });
        const a = f.reviews.get(id(1))!.conditionAssessment!, b = f.reviews.get(id(2))!.conditionAssessment!;
        a.confidence = b.confidence = "medium";
        a.cgcGrade = 6.5; b.cgcGrade = 5.5;
        a.coverage.surface = !hidden;
        for (const c of [a,b]) c.findings.push({ area: "surface", severity: c.coverage.surface ? "minor" : "unassessable",
            detail: c.coverage.surface ? "Light surface wear" : "Holder reflections obscure the holo", photoIndices: [1] });
        const result = await f.evaluate(request());
        assert.equal(result.recommendations[0]?.listingId, id(expected));
        assert.deepEqual([a.grade, b.grade, a.condition], [6, 5, "lightly-played"]);
    }
});

test("Nidoqueen: unresolved fold risk on one face is distinct from a reflection or confirmed crease", async () => {
    for (const [detail, expected] of [
        ["A line crosses the artwork. Cannot determine whether it is a crease or reflection.", 2],
        ["Possible crease near the right border.", 2],
        ["A short horizontal line may indicate a crease.", 2],
        ["No definite scratch or crease.", 1],
        ["No crease on the front and a possible crease on the back.", 2],
        ["Vertical line on the back of the card in a sleeve, cannot rule out a crease.", 2],
        ["Small crease at top right corner without colour loss.", 2],
        ["No definite crease is visible.", 1],
        ["The line is a scratch, not a crease.", 1],
        ["A line across the artwork moves with angled light. No crease is visible.", 1],
        ["A crease crosses the artwork.", 2],
    ] as const) {
        const rows = [listing(1, 10.91), listing(2, 18.49)];
        const f = fixture(rows, [5, 5]);
        const a = f.reviews.get(id(1))!.conditionAssessment!;
        a.findings.push({ area: "surface", severity: "moderate", detail, photoIndices: [1] });
        const result = await f.evaluate(request());
        assert.equal(result.recommendations[0]?.listingId, id(expected), detail);
        assert.deepEqual(result.excludedListingIds, expected === 2 ? [id(1)] : [], detail);
        assert.equal(a.condition, "lightly-played");
    }
});

test("[critical:photoCrease] Dark Arbok HP with an unexplained edge mark needs clearer evidence before recommendation", async () => {
    const row = listing(1, 10);
    for (const [label, area, detail, expected] of [
        ["Heavily played (Poor)", "back", "A small light mark is visible near the lower-left edge.", 0],
        ["Heavily played (Poor)", "edges", "Minor edge whitening including a small mark on the back left edge.", 0],
        ["Heavily played (Poor)", "back", "A tiny white chip is visible on the edge.", 1],
        ["Moderately played (Very good)", "back", "A small light mark is visible near the lower-left edge.", 1],
    ] as const) {
        const f = fixture([row], [6], { finalist: async () => ({ ...row, cardCondition: label }) });
        const assessment = f.reviews.get(row.id)!.conditionAssessment!;
        assessment.confidence = "medium";
        assessment.findings.push({ area, detail, photoIndices: [2], severity: "minor" });
        const result = await f.evaluate(request([row.id]));
        assert.equal(result.recommendations.length, expected, label + detail);
        assert.deepEqual([assessment.condition, assessment.grade], ["lightly-played", 6]);
    }
});

test("[critical:printing] Dark Gyarados 8/82 cannot win on a prerelease, hidden stamp region or obsolete review", () => {
    const search = parseCardSearch({ name: "Dark Gyarados", number: "8/82", set: "Team Rocket", edition: "unlimited", grader: "raw" });
    const offer = review(listing(1, 26.99), 5);
    const clear = { feature: "variant-stamp" as const, value: "absent" as const, photoIndices: [1], evidence: "Clear artwork and stamp area" };
    const stamped = { ...clear, value: "present" as const, evidence: "Dark PRERELEASE at lower right of holo" };
    const blocked = { ...clear, value: "unreadable" as const, evidence: "Reflection across lower right" };
    const eligible = (...observations: NonNullable<ListingReview["printingAssessment"]>["observations"]) =>
        supportedReview({ ...offer, printingAssessment: { release: "other", edition: "unlimited", confidence: "high", observations } }, search, true);
    assert.equal(eligible(clear), true);
    assert.equal(eligible(stamped), false);
    assert.equal(eligible(blocked), false);
    assert.equal(eligible(), false);
    assert.equal(eligible(clear, { ...stamped, photoIndices: [2] }), false);
    assert.equal(eligible(blocked, { ...clear, photoIndices: [2] }), true);
    assert.equal(eligible({ ...clear, photoIndices: [3] }), false);
});

test("[critical:tear] Dark Slowbro corner tear blocks a pick even with a valid price", async () => {
    for (const [note, expected] of [["Tearing on top left corner", 0], ["Tear along the lower-right edge", 0],
        ["No tearing on top left corner", 1], ["Torn sleeve", 1], ["Normal wear and tear", 1]] as const) {
        const row = listing();
        row.title += " (" + note + ")";
        const f = fixture([row], [4]);
        assert.equal((await f.evaluate(request([row.id]))).recommendations.length, expected, note);
    }
});

function holoPair(visible: ListingReview, obscured: ListingReview) {
    for (const copy of [visible, obscured]) {
        const a = copy.conditionAssessment!;
        a.condition = "near-mint";
        a.cgcGrade = 7.5;
        a.coverage.surface = copy === visible;
        a.findings = [
            { area: "corners", severity: "minor", detail: "Small corner nick", photoIndices: [2] },
            { area: "edges", severity: copy === visible ? "minor" : "none-visible", detail: "Back edges", photoIndices: [2] },
            { area: "surface", severity: copy === visible ? "minor" : "unassessable", detail: "Holo surface", photoIndices: [1] },
            { area: "front", severity: "none-visible", photoIndices: [1], detail: "Front visible." }, { area: "back", severity: "none-visible", photoIndices: [2], detail: "Back visible." },
        ];
    }
}

test("a hidden holo over twice the delivered price loses its slot to one equally graded, well photographed copy", async () => {
    for (const scenario of ["selected", "backup"]) {
        const rows = [35, 39, 41, 45, 80, 49].map((price, i) => listing(i + 1, price));
        const checked: string[] = [];
        const f = fixture(rows, [7, 6, 6, 6, 7, 5], {
            select: async () => ({ picks: [1, 2, 3, 4, scenario === "backup" ? 6 : 5].map(i => pick(id(i))) }),
            finalist: async (key: string) => {
                checked.push(key);
                const row = { ...rows.find(item => item.id === key)!, retrievedAt: at };
                if (scenario === "backup" && key === id(6)) row.availability = "UNAVAILABLE";
                return row;
            },
        });
        holoPair(f.reviews.get(id(1))!, f.reviews.get(id(5))!);
        const result = await f.evaluate(request(rows.map(row => row.id)));
        assert.deepEqual(result.recommendations.map(p => p.total), scenario === "selected" ? [35, 39, 41, 45, 49] : [35, 39, 41, 45], scenario);
        assert.deepEqual(checked.sort(), rows.map(row => row.id).sort(), "each finalist checked once");
        assert.ok(result.evaluatedListingIds.includes(id(5)), "retain the assessed offer as evidence");
        assert.ok(result.evidence.some(e => e.listingId === id(5)));
    }
});

test("a single cheaper offer needs verified comparable terms, both grades and cited mild wear to displace a hidden holo", async () => {
    for (const scenario of ["exactly twice", "sold", "changed shipping", "changed photo", "missing feedback", "different edition",
        "non-holo", "higher PSA", "higher CGC",
        "missing CGC", "lower confidence", "both visible", "both hidden", "uncited surface", "missing corners",
        "worn edges", "limited back"]) {
        const rows = [listing(1, 35), listing(2, 80)];
        const search = { ...criteria, edition: "any" as const };
        if (scenario === "different edition") {
            rows[1]!.title = "1999 Mewtwo 10/102 Base Set 1st Edition Holo";
            rows[1]!.aspects.Edition = "1st Edition";
        }
        if (scenario === "non-holo") {
            search.finish = "non-holo";
            for (const row of rows) {
                row.title = row.title.replace(" Holo", " Non-Holo");
                row.aspects.Finish = "Non-Holo";
            }
        }
        if (scenario === "exactly twice") rows[0]!.shipping = 5;
        const f = fixture(rows, [7, 7], {
            context: async (_search: string, key: string) => ({ criteria: search, review: f.reviews.get(key)! }),
            finalist: async (key: string) => {
                const row = { ...rows.find(item => item.id === key)!, retrievedAt: at };
                if (key === id(1) && scenario === "sold") row.availability = "UNAVAILABLE";
                if (key === id(1) && scenario === "changed shipping") row.shipping = 1;
                if (key === id(1) && scenario === "changed photo") row.images = row.images.slice(0, 1);
                if (key === id(1) && scenario === "missing feedback") row.seller = { ...row.seller!, feedbackPercentage: null };
                return row;
            },
        });
        const cheap = f.reviews.get(id(1))!, premium = f.reviews.get(id(2))!;
        holoPair(cheap, premium);
        const a = cheap.conditionAssessment!, b = premium.conditionAssessment!;
        if (scenario === "exactly twice") Object.assign(cheap.refreshedTerms!, { shipping: 5, total: 40 });
        if (scenario === "different edition") premium.resolvedIdentity![0]!.value = "1st Edition";
        if (scenario === "higher PSA") b.grade = 8;
        if (scenario === "higher CGC") b.cgcGrade = 8;
        if (scenario === "missing CGC") { delete a.cgcGrade; delete b.cgcGrade; }
        if (scenario === "lower confidence") a.confidence = "medium";
        if (scenario === "both visible") b.coverage.surface = true;
        if (scenario === "both hidden") a.coverage.surface = false;
        if (scenario === "uncited surface") a.findings[2]!.photoIndices = [];
        if (scenario === "missing corners") a.findings.shift();
        if (scenario === "worn edges") a.findings[1]!.severity = "moderate";
        if (scenario === "limited back") cheap.backBorderRisk = "unresolved";
        const result = await f.evaluate({ ...request(), criteria: search });
        assert.ok(result.recommendations.some(p => p.listingId === premium.listingId), scenario);
        assert.equal(result.recommendations.length, ["sold", "changed shipping", "changed photo"].includes(scenario) ? 1 : 2, scenario);
    }
});

test("Slowking skips a $765 duplicate when two verified LP copies under $82 have equal grades", async () => {
    for (const scenario of ["selected", "backup", "better grade", "cheaper offers sold"]) {
        const rows = [50, 71.53, 81, 81.69, 765, 55].map((price, i) => listing(i + 1, price));
        const f = fixture(rows, [5, 6, 5, 6, scenario === "better grade" ? 8 : 6, 4], {
            select: async () => ({ picks: [1, 2, 3, 4, scenario === "backup" ? 6 : 5].map(i => pick(id(i))) }),
            finalist: async (listingId: string) => {
                const row = { ...rows.find(item => item.id === listingId)!, retrievedAt: at };
                if (scenario === "backup" && listingId === id(6) ||
                    scenario === "cheaper offers sold" && [id(2), id(4)].includes(listingId)) row.availability = "UNAVAILABLE";
                return row;
            },
        });
        for (const i of [1, 6]) f.reviews.get(id(i))!.conditionAssessment!.condition = "moderately-played";
        const result = await f.evaluate(request(rows.map(row => row.id)));
        const totals = result.recommendations.map(p => p.total);
        assert.equal(totals.includes(765), scenario === "better grade" || scenario === "cheaper offers sold", scenario);
        if (scenario === "selected") assert.ok(totals.includes(55));
        if (scenario === "backup") assert.equal(totals.length, 4);
        assert.ok(result.evaluatedListingIds.includes(id(5)), "the high price is still a valid comparison");
    }
});

test("Typhlosion: a second offer with the same full gallery invalidates either pick, even when only one reached review", async () => {
    const copy = listing(81, 107.69), twin = listing(82, 101.32);
    const scope = "f9779716-d5bc-40c5-b108-631b969c5521";
    const add = (row: ListingDetails, images: string[]) => withProviderContext({ searchId: scope }, () =>
        rememberSearchSummaries([{ itemId: row.id, itemWebUrl: row.url, title: row.title,
            image: { imageUrl: images[0] }, additionalImages: images.slice(1).map(imageUrl => ({ imageUrl })),
            price: { value: String(row.price), currency: "USD" }, buyingOptions: ["FIXED_PRICE"] }]));
    const check = async (row: ListingDetails, search = scope) => {
        const f = fixture([row], [6], { summary: () => row });
        return (await f.evaluate({ ...request([row.id]), searchId: search })).recommendations.length;
    };
    await add(copy, copy.images);
    await add(copy, copy.images);
    assert.equal(await check(copy), 1, "another page of the same listing is harmless");
    await add(twin, [copy.images[0]!, copy.images[1]!.replace("/back/", "/other-back/")]);
    assert.equal(await check(copy), 1, "one shared photo is insufficient");
    await add(twin, [...copy.images].reverse().map(url => url.replace("1600.jpg", "500.webp")));
    assert.equal(await check(copy), 0);
    assert.equal(await check(twin), 0);
    assert.equal(await check(copy, searchId), 1, "another search has its own evidence");
});

test("identical current evidence produces the same comparison and five ordered picks across dates and arrival orders", async () => {
    const rows = [4, 2, 6, 3, 1, 5].map(n => listing(n, 32));
    const prompts: string[] = [];
    const expected = [1, 2, 3, 4, 5].map(id);
    for (const [i, order] of [rows, [...rows].reverse()].entries()) {
        const f = fixture(order, order.map(() => 7), {
            now: () => new Date(Date.parse(at) + i * 86400000),
            select: async ({ prompt }: { prompt: string }) => {
                prompts.push(prompt);
                return { picks: JSON.parse(prompt).candidates.slice(0, 5).map((row: { listingId: string }) => pick(row.listingId)) };
            },
        });
        for (const row of f.reviews.values()) row.refreshedTerms!.checkedAt = new Date(Date.parse(at) + i * 86400000).toISOString();
        const result = await f.evaluate(request(order.map(row => row.id)));
        assert.deepEqual(result.recommendations.map(row => row.listingId), expected);
    }
    assert.ok(prompts.length >= 2);
    assert.equal(new Set(prompts).size, 1);
});

test("[critical:damage] a two-photo Hitmonchan with an explicit MP title cannot win as near mint", async () => {
    for (const [suffix, veto] of [["Holo MP", true], ["Moderately Played", true], ["LP or MP", false], ["70 HP", false], ["Holo", false]] as const) {
        const copy = listing(1, 13.24);
        copy.title += " " + suffix;
        const f = fixture([copy], [9]);
        const result = await f.evaluate(request([copy.id]));
        assert.equal(result.recommendations.length, veto ? 0 : 1, suffix);
        assert.equal(f.reviews.get(copy.id)!.conditionAssessment!.grade, 9);
    }
});

test("deterministic selection skips a repriced winner, promotes verified replacements and needs no selector", async () => {
    const rows = Array.from({ length: 7 }, (_, index) => listing(index + 1, 10 + index));
    for (const ordered of [rows, [...rows].reverse()]) {
        const f = fixture(ordered, rows.map(() => 8), {
            rawBands: [], verifyEnabled: false,
            select: async () => assert.fail("paid selector called"),
            finalist: async (key: string) => key === id(1) ? { ...rows[0]!, price: 40 } : rows.find(row => row.id === key)!,
        });
        const result = await f.evaluate(request(ordered.map(row => row.id)));
        assert.deepEqual(result.recommendations.map(r => r.listingId), [2, 3, 4, 5, 6].map(id));
    }
});

test("a copy whose shipping fell at its live read is compared again at the new price, not dropped", async () => {
    // Gengar 267850087686, December 24: 348 + 10.44 became 348 + 3.48 and the copy disappeared.
    for (const looks of [false, true]) {
        const rows = [1, 2, 3, 4, 5, 6].map(index => ({ ...listing(index, 100 + index), shipping: 10, images: [0, 1, 2].map(n => `https://i.ebayimg.com/images/g/c${index}p${n}/s-l1600.jpg`) }));
        const live: string[] = [], totals: number[] = [];
        const f = fixture(rows, rows.map(() => 6), {
            select: async ({ prompt }: { prompt: string }) => {
                const offers = JSON.parse(prompt).candidates as { listingId: string; total: number }[];
                totals.push(offers.find(row => row.listingId === id(3))!.total);
                return { picks: offers.sort((a, b) => a.total - b.total).slice(0, 5).map(row => pick(row.listingId, "quality-for-price", null, null)) };
            },
            finalist: async (listingId: string) => { live.push(listingId); return { ...rows.find(row => row.id === listingId)!, ...(listingId === id(3) && { shipping: 3 }) }; },
            // The saved check still has the old price.
            everyPhoto: async (_search: string, listingId: string) => {
                const old = f.reviews.get(listingId)!;
                return { ...old, strongGradePhotos: [1, 2, 3], conditionAssessment: { ...old.conditionAssessment!, grade: 7, cgcGrade: 7 } };
            } });
        for (const [key, value] of f.reviews) f.reviews.set(key, { ...value, refreshedTerms: { ...value.refreshedTerms!, shipping: 10, total: value.refreshedTerms!.price! + 10 },
            reviewedPhotoCount: 3, availablePhotoCount: 3,
            ...(looks && { strongGrade: true, strongGradePhotos: [1, 2] }) });
        const result = await f.evaluate(request(rows.map(row => row.id)));
        assert.deepEqual([totals[0], totals[1]], [113, 106]);
        const best = result.recommendations[0]!, review = result.verifiedReviews!.findLast(row => row.listingId === id(3))!;
        assert.deepEqual([best.listingId, best.total, review.refreshedTerms!.shipping], [id(3), 106, 3]);
        assert.equal(result.recommendations.length, 5);
        assert.equal(result.evidence.find(row => row.listingId === id(3))!.key, dealEvidenceKey(review), "the page accepts the new price");
        assert.equal(new Set(live).size, live.length, "no copy is read twice");
    }
});

test("a listing with several copies for sale can't lead on the grade of the one in its photos", async () => {
    // Alakazam 1/110 920165486022, December 25: graded 9 and sold as lightly played, with 4 for sale. Search results don't give the number.
    for (const [title, grade, condition] of [[" LP", 6, "lightly-played"], ["", 7, "near-mint"]] as const) for (const looks of [false, true]) {
        const rows = [1, 2, 3].map(index => ({ ...listing(index, 100 + index), ...(index === 1 && { title: listing(1, 101).title + title }), images: [0, 1, 2].map(n => `https://i.ebayimg.com/images/g/c${index}p${n}/s-l1600.jpg`) }));
        const live: string[] = [];
        const f = fixture(rows, [9, 8, 8], {
            select: async ({ prompt }: { prompt: string }) => ({ picks: (JSON.parse(prompt).candidates as { listingId: string; condition: { grade: number } }[])
                .sort((a, b) => b.condition.grade - a.condition.grade || a.listingId.localeCompare(b.listingId)).slice(0, 5).map(row => pick(row.listingId, "quality-for-price", null, null)) }),
            finalist: async (listingId: string) => { live.push(listingId); return { ...rows.find(row => row.id === listingId)!, ...(listingId === id(1) && { copies: 4 }) }; },
            // All its photos still show a 9.
            everyPhoto: async (_search: string, listingId: string) => ({ ...f.reviews.get(listingId)!, strongGradePhotos: [1, 2, 3] }) });
        for (const [key, value] of f.reviews) f.reviews.set(key, { ...value, reviewedPhotoCount: 3, availablePhotoCount: 3, ...(looks && { strongGrade: true, strongGradePhotos: [1, 2] }) });
        const result = await f.evaluate(request(rows.map(row => row.id)));
        const held = result.verifiedReviews!.findLast(row => row.listingId === id(1))!;
        assert.deepEqual([held.conditionAssessment!.grade, held.conditionAssessment!.condition], [grade, condition]);
        assert.match(held.conditionAssessment!.summary, title ? /The seller calls it lightly played/ : /The seller has several of these/);
        assert.equal(result.recommendations[0]!.listingId, id(2), `${condition}, all photos ${looks}`);
        assert.equal(result.evidence.find(row => row.listingId === id(1))!.key, dealEvidenceKey(held), "the page accepts the lower grade");
        assert.equal(new Set(live).size, live.length, "no copy is read twice");
    }
});

test("a copy that joins the picks late keeps its place when its shipping fell", async () => {
    // Two ways in: the best deal is gone and the rest are compared again, or a pick is sold and the next copy fills its place.
    for (const gone of [1, 3]) {
        const rows = [1, 2, 3, 4, 5, 6].map(index => ({ ...listing(index, 100 + index), shipping: 10 })), live: string[] = [];
        const f = fixture(rows, rows.map(() => 6), {
            select: async ({ prompt }: { prompt: string }) => ({ picks: (JSON.parse(prompt).candidates as { listingId: string; total: number }[])
                .sort((a, b) => a.total - b.total).slice(0, 5).map(row => pick(row.listingId, "quality-for-price", null, null)) }),
            finalist: async (listingId: string) => { live.push(listingId); return { ...rows.find(row => row.id === listingId)!, ...(listingId === id(6) && { shipping: 9 }), ...(listingId === id(gone) && { availability: "OUT_OF_STOCK" as const }) }; } });
        for (const [key, value] of f.reviews) f.reviews.set(key, { ...value, refreshedTerms: { ...value.refreshedTerms!, shipping: 10, total: value.refreshedTerms!.price! + 10 } });
        const result = await f.evaluate(request(rows.map(row => row.id)));
        const late = result.recommendations.find(row => row.listingId === id(6)), review = result.verifiedReviews?.findLast(row => row.listingId === id(6));
        assert.equal(late?.total, 115, `without copy ${gone}`);
        assert.equal(result.evidence.find(row => row.listingId === id(6))!.key, dealEvidenceKey(review!), "the page accepts the new price");
        assert.equal(result.recommendations.length, 5);
        assert.equal(new Set(live).size, live.length, "no copy is read twice");
    }
});

test("limited back visibility cannot force clear evidence behind cheaper copies in live selection", async () => {
    for (const n of [2, 6]) {
        const rows = Array.from({ length: n }, (_, i) => listing(i + 1, 100 - i / 10));
        let prompt = "";
        const f = fixture(rows, rows.map(() => 8), {
            verifyEnabled: false,
            select: async (input: { prompt: string }) => {
                prompt = input.prompt;
                return { picks: [pick(id(1))] };
            },
        });
        for (let i = 2; i <= n; i++) f.reviews.get(id(i))!.backBorderRisk = i % 2 ? "unresolved" : "interrupted";
        const result = await f.evaluate(request(rows.map(row => row.id)));
        assert.equal(result.recommendations[0]?.listingId, id(1));
        assert.equal(result.recommendations.length, Math.min(5, n));
        const [clear, affected] = JSON.parse(prompt).candidates;
        assert.equal(clear.winnerEligible, true);
        assert.ok(!clear.contextOnly);
        assert.equal(clear.condition.backBorderVisibility, undefined);
        assert.equal(affected.condition.backBorderVisibility, "limited");
        assert.equal(affected.condition.grade, 8);
        assert.equal(affected.condition.condition, "near-mint");
        // The signal alone cannot disqualify a copy. Where both have
        // the same limitation the regular lower-price rule still applies.
        f.reviews.get(id(1))!.backBorderRisk = "interrupted";
        const tied = await f.evaluate(request(rows.map(row => row.id)));
        assert.equal(tied.recommendations[0]?.listingId, id(n));
    }
});

test("a back edge obscured by a stand on white cannot establish a full near-mint premium", async () => {
    const { rawOffer } = await import("../../server/search/deal-evaluation.ts");
    const row = review(listing(), 8);
    row.refreshedTerms = { price: 100, total: 100, shipping: 0 };
    assert.equal(rawOffer(row, "seller")?.limitedViews, false);
    const limited = rawOffer({ ...row, backBorderRisk: "interrupted" }, "seller");
    assert.equal(limited?.limitedViews, true);
    assert.equal(limited?.psa, 8);
    assert.equal(limited?.band, "NM");
});

test("Dark Gyarados: a third promotional picture supplies no additional condition evidence", async () => {
    const { rawOffer } = await import("../../server/search/deal-evaluation.ts");
    const row = review(listing(), 6);
    row.refreshedTerms = { price: 50, total: 50, shipping: 0 };
    row.photos.push({ index: 3, url: "https://i.ebayimg.com/advert.jpg" });
    row.conditionAssessment.confidence = "medium";
    row.conditionAssessment.findings[0].photoIndices = [1,2];
    assert.equal(rawOffer(row, "seller")?.limitedViews, true);
    row.conditionAssessment.findings[0].photoIndices.push(3);
    assert.equal(rawOffer(row, "seller")?.limitedViews, false);
});

test("Find records a private live comparison only from confirmed finalists with no new reads", async () => {
    const { studyForAudit } = await import("../../server/value/market-calibration.ts");
    const rows = [listing(1,100), listing(2,105)];
    rows[1].seller!.username = "another";
    let reads = 0;
    const f = fixture(rows, [8,8], {
        market: async (c, reviews) => loadDealMarketComparisons(c, reviews, undefined, {
            catalog: async () => catalogCard(), now: () => new Date(at),
            get: async () => ({ data: [sale({title:"1999 Mewtwo 10/102 Base Set Unlimited Holo NM",grader:null,grade:null,
                price:90, listing_url:"https://www.ebay.com/itm/120000000010"})] })
        }),
        finalist: async (key) => { reads++; return rows.find(r => r.id === key); },
        select: async () => ({ picks: [pick(id(1),"quality-for-price",id(2)),pick(id(2),"quality-for-price",id(1))] })
    });
    for (const r of f.reviews.values()) for (const area of ["surface","corners"])
        r.conditionAssessment!.findings.push({ area, severity:"none-visible", photoIndices:[1], detail:"Clean" });
    const result = await f.evaluate(request());
    assert.equal(result.recommendations.length, 2);
    assert.equal(result.marketComparisons.length, 1);
    assert.equal(studyForAudit(result)?.current, 90);
    assert.equal(studyForAudit(result)?.sellers, 1);
    assert.ok(studyForAudit(result)!.dynamic > 90);
    assert.doesNotMatch(JSON.stringify(result), /floorDynamic|marketStudy/);
    assert.equal(reads, 2);
});

test("raw Find winner records a missing paid page privately without changing picks or retrying", async () => {
    const { marketAuditFields } = await import("../../server/value/market-calibration.ts");
    let requests = 0;
    const f = fixture([listing()], [8], { market: async () => { requests++; return []; } });
    for (const area of ["surface","corners"])
        f.reviews.get(id(1))!.conditionAssessment!.findings.push({ area, severity:"none-visible", photoIndices:[1], detail:"Clean" });
    const result = await f.evaluate(request([id(1)]));
    assert.equal(result.recommendations[0].listingId, id(1));
    assert.deepEqual(marketAuditFields(result), { marketStudyMiss: "no-exact-paid-page" });
    assert.doesNotMatch(JSON.stringify(result), /marketStudy|no-exact-paid-page/);
    assert.equal(requests, 1);
});

function labelledPicks(labels: string[], order: number[], deterministic = false, search = criteria) {
    const rows = labels.map((_,i) => listing(i + 1, 1.49));
    const checked: string[] = [];
    const f = fixture(rows, rows.map(() => 6), {
        ...(deterministic && { rawBands: [] }),
        context: async (_search: string, listingId: string) => ({ criteria: search, review: f.reviews.get(listingId)! }),
        select: async () => ({ picks: order.map(i => pick(id(i))) }),
        finalist: async key => {
            checked.push(key);
            const i = rows.findIndex(r => r.id === key);
            return { ...rows[i], cardCondition: labels[i] };
        },
    });
    for (const r of f.reviews.values()) {
        const a = r.conditionAssessment!;
        a.cgcGrade = 6.5;
        a.findings[0].severity = "minor";
        a.findings.push({ area:"corners", severity:"minor", photoIndices:[2], detail:"Slight whitening" },
            { area:"surface", severity:"none-visible", photoIndices:[1], detail:"Clean surface" });
    }
    return { ...f, checked, run: () => f.evaluate(request(order.map(id))) };
}

test("a copy its seller calls LP no longer pulls ahead of a clean one the comparison put first, and the log keeps that order", async t => {
    // Koga's Beedrill 9/132, December 26: $22 titled "LP" with two photos, graded 7, led over a $35 near mint copy graded 8.
    const info = t.mock.method(console, "info", () => {});
    for (const [title, first] of [["", 1], [" LP", 2]] as const) {
        const rows = [{ ...listing(1, 22), title: listing(1, 22).title + title }, { ...listing(2, 35), title: `${listing(2, 35).title} - NM` }];
        const f = fixture(rows, [7, 8], { select: async () => ({ picks: [pick(id(2), "quality-for-price", null, null), pick(id(1), "quality-for-price", null, null)] }) });
        for (const [key, value] of f.reviews) f.reviews.set(key, { ...value, strongGrade: true });
        const result = await f.evaluate(request(rows.map(row => row.id)));
        assert.equal(result.recommendations[0]!.listingId, id(first), title);
        assert.deepEqual(JSON.parse(String(info.mock.calls.findLast(call => call.arguments[0] === "final-comparison")!.arguments[1])).aiOrder, [id(2), id(1)]);
        const sent = sentComparisons.get(result)!.at(-1)!;
        assert.deepEqual(sent.order, [id(2), id(1)]);
        assert.deepEqual(sent.copies.map(copy => [copy.id, copy.total, copy.psa]), [[id(1), 22, title ? 6 : 7], [id(2), 35, 8]], "in the order sent");
    }
});

test("Koga's Beedrill 9/132: the $35 near mint copy leads, over the dearer 9 the comparison put first and the cheap one called LP", async () => {
    // The live search that was right, December 26, at its prices and photo grades.
    const rows = [[42.99, "NM"], [35, "NM"], [22, "LP"], [19.99, "MP"]].map(([price, word], i) => ({ ...listing(i + 1, Number(price)), title: `${listing(i + 1, 1).title} ${word}` }));
    const f = fixture(rows, [9, 8, 7, 4], { select: async () => ({ picks: [1, 2, 3, 4].map(n => pick(id(n), "quality-for-price", null, null)) }) });
    for (const [key, value] of f.reviews) f.reviews.set(key, { ...value, strongGrade: true });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(row => row.listingId), [2, 1, 3, 4].map(id));
});

test("two copies level on their sellers' words: a lower price alone doesn't put the more worn one first", async () => {
    // Moltres 12/62, December 26: a bent corner at $29.51 replaced a sound copy at $35.99, both called moderately played.
    for (const [grades, first] of [[[6, 5], 1], [[6, 6], 2]] as const) {
        const rows = [36, 30].map((price, i) => ({ ...listing(i + 1, price), title: `${listing(i + 1, price).title} MP` }));
        const f = fixture(rows, [...grades], { select: async () => ({ picks: [pick(id(1), "quality-for-price", null, null), pick(id(2), "quality-for-price", null, null)] }) });
        for (const saved of f.reviews.values()) saved.conditionAssessment!.cgcGrade = saved.conditionAssessment!.grade! + 0.5;
        const result = await f.evaluate(request(rows.map(row => row.id)));
        assert.equal(result.recommendations[0]!.listingId, id(first), String(grades));
    }
});

test("the five hold the best clean copy and the best worn one, and the first pick stays first", async () => {
    const run = async (grades: number[], prices: number[], order: number[]) => {
        const rows = prices.map((price, i) => listing(i + 1, price)), search = { ...criteria, condition: "any" as const };
        const f = fixture(rows, grades, { select: async () => ({ picks: order.map(n => pick(id(n), "quality-for-price", null, null)) }),
            context: async (_search: string, listingId: string) => ({ criteria: search, review: f.reviews.get(listingId)! }) });
        for (const saved of f.reviews.values()) {
            const a = saved.conditionAssessment!;
            saved.strongGrade = true;
            a.condition = a.grade! >= 7 ? "near-mint" : a.grade! >= 6 ? "lightly-played" : a.grade! >= 4 ? "moderately-played" : "heavily-played";
        }
        return (await f.evaluate({ ...request(rows.map(row => row.id)), criteria: search })).recommendations.map(row => row.listingId);
    };
    // Kangaskhan 21/64: five worn copies, and the near mint one at $4.39 left out.
    const kangaskhan = await run([5, 4, 4, 4, 4, 7], [3.10, 1.99, 2.54, 2.69, 2.78, 4.39], [1, 2, 3, 4, 5]);
    assert.equal(kangaskhan[0], id(1));
    assert.ok(kangaskhan.includes(id(6)), "the clean copy");
    assert.ok(kangaskhan.includes(id(2)), "the best worn copy keeps its place");
    // Kingdra 8/111: clean copies only, and a worn one that costs less than all of them left out.
    const clean = [7, 7, 6, 6, 6], prices = [12.11, 33.98, 15.50, 18.99, 19];
    assert.ok((await run([...clean, 5], [...prices, 11.99], [1, 2, 3, 4, 5])).includes(id(6)), "the worn copy");
    assert.ok(!(await run([...clean, 5], [...prices, 12.50], [1, 2, 3, 4, 5])).includes(id(6)), "a worn copy that costs more than a clean one");
});

test("level on their sellers' words, the better looking copy can't ask any price", async () => {
    // Photos of 8 against 6, both called LP: 1.8 times the price is the most it may ask, as between any lightly played and near mint copy.
    for (const [price, first] of [[45, 1], [60, 2]] as const) {
        const rows = [price, 30].map((total, i) => ({ ...listing(i + 1, total), title: `${listing(i + 1, total).title} LP` }));
        const f = fixture(rows, [8, 6], { select: async () => ({ picks: [pick(id(1), "quality-for-price", null, null), pick(id(2), "quality-for-price", null, null)] }) });
        const result = await f.evaluate(request(rows.map(row => row.id)));
        assert.equal(result.recommendations[0]!.listingId, id(first), `$${price}`);
    }
});

test("a seller's better condition words never change the order of the picks", async () => {
    const nm = "Near mint or better", lp = "Lightly played (Excellent)";
    const run = async (labels: string[], prices: number[], deterministic: boolean, title = "") => {
        const f = labelledPicks(labels, labels.map((_, i) => i + 1), deterministic);
        for (const [i, row] of f.rows.entries()) {
            row.price = prices[i]!;
            if (!i) row.title += title;
            const saved = f.reviews.get(row.id)!;
            saved.refreshedTerms!.price = saved.refreshedTerms!.total = row.price;
            saved.sourceFingerprint = listingSourceFingerprint(row);
        }
        return (await f.run()).recommendations;
    };
    // An exact tie, and a cheaper copy its seller praises more, with the app grading every copy the same.
    for (const prices of [[1.49, 1.49, 1.49], [1.49, 2.49, 3.49]]) for (const deterministic of [false, true]) {
        const plain = (await run([lp, lp, lp], prices, deterministic)).map(p => p.listingId);
        assert.equal(plain.length, 3);
        for (const labels of [[nm, lp, lp], [lp, nm, lp], [nm, nm, lp]]) {
            const picks = await run(labels, prices, deterministic);
            assert.deepEqual(picks.map(p => p.listingId), plain);
            // The label itself still reaches the page, for reference.
            for (const pick of picks) assert.equal(pick.sellerCondition, labels[[1, 2, 3].findIndex(n => id(n) === pick.listingId)]);
        }
        assert.deepEqual((await run([lp, lp, lp], prices, deterministic, " NM")).map(p => p.listingId), plain);
    }
});

test("a seller's Heavily played read only at the last price check still lowers the copy", async () => {
    // Machamp 307321554816, December 25: the best pick said "Moderately played" beside its seller's "Heavily played (Poor)".
    const shown = async (labels: string[], prices: number[], condition: typeof criteria.condition = "any") => {
        const search = { ...criteria, condition }, f = labelledPicks(labels, labels.map((_, i) => i + 1), true, search);
        for (const [i, row] of f.rows.entries()) {
            row.price = prices[i]!;
            const saved = f.reviews.get(row.id)!;
            saved.refreshedTerms!.price = saved.refreshedTerms!.total = row.price;
            saved.sourceFingerprint = listingSourceFingerprint(row);
        }
        const result = await f.evaluate({ ...request(labels.map((_, i) => id(i + 1))), criteria: search });
        const reviews = result.verifiedReviews ?? [];
        return { result, picks: result.recommendations.map(row => {
            const review = reviews.findLast(item => item.listingId === row.listingId) ?? f.reviews.get(row.listingId)!;
            assert.equal(result.evidence.find(item => item.listingId === row.listingId)!.key, dealEvidenceKey(review), "the page accepts the grade shown");
            return [row.listingId, review.conditionAssessment!.condition, review.conditionAssessment!.grade, review.photoAssessment?.grade];
        }), checked: f.checked };
    };
    const hp = "Heavily played (Poor)", lp = "Lightly played (Excellent)";
    const tie = await shown([hp, lp, lp], [1.49, 1.49, 1.49]);
    assert.deepEqual(tie.picks.map(row => row[0]), [id(2), id(3), id(1)], "it no longer leads at the same price");
    assert.deepEqual(tie.picks[2]!.slice(1), ["heavily-played", 4, 6], "the photo grade is kept beside it");
    assert.equal(new Set(tie.checked).size, tie.checked.length, "no copy is read twice");
    // Every seller says it: no pick is lost.
    assert.deepEqual((await shown([hp, hp, hp], [1.49, 2.49, 3.49])).picks.map(row => row[1]), ["heavily-played", "heavily-played", "heavily-played"]);
    // It doesn't fit a search for lightly played or better.
    assert.deepEqual((await shown([hp, lp, lp], [1.49, 1.49, 1.49], "lightly-played-or-better")).picks.map(row => row[0]), [id(2), id(3)]);
});

test("the best deal is graded from all its photos before it is shown, and the next one takes over when a crease turns up", async () => {
    // Dark Alakazam 147462429396, December 24: the best deal had a crease that shows in its second photo, but was graded from two others.
    const run = async (creased: number[], { photos = 3, seen = [1, 2], fail = false, gone = [] as number[], best = 0, worn = 0 } = {}) => {
        const rows = [1, 2, 3, 4, 5].map(index => ({ ...listing(index, 100 + index), images: Array.from({ length: photos }, (_, n) => `https://i.ebayimg.com/images/g/c${index}p${n}/s-l1600.jpg`) }));
        const looks: string[] = [], live: string[] = [];
        const f = fixture(rows, rows.map((_, index) => index + 1 === best ? 7 : index + 1 === worn ? 3 : 6), {
            select: async ({ prompt }: { prompt: string }) => ({ picks: (JSON.parse(prompt).candidates as { listingId: string; condition: { grade: number } }[])
                .sort((a, b) => b.condition.grade - a.condition.grade || a.listingId.localeCompare(b.listingId)).slice(0, 5).map(row => pick(row.listingId, "quality-for-price", null, null)) }),
            finalist: async (listingId: string) => { live.push(listingId); return { ...rows.find(row => row.id === listingId)!, ...(gone.some(index => id(index) === listingId) && { availability: "OUT_OF_STOCK" as const }) }; },
            everyPhoto: async (_search: string, listingId: string) => {
                looks.push(listingId);
                if (fail) return null;
                const old = f.reviews.get(listingId)!, all = { ...old, strongGradePhotos: old.photos.map(photo => photo.index) };
                return !creased.some(index => id(index) === listingId) ? all : { ...all, conditionAssessment: { ...old.conditionAssessment!, condition: "damaged", grade: 3, cgcGrade: 3,
                    findings: [...old.conditionAssessment!.findings, { area: "front", detail: "A crease crosses the top border.", photoIndices: [3], severity: "major" }] } };
            } });
        for (const [key, value] of f.reviews) f.reviews.set(key, { ...value, strongGrade: true, strongGradePhotos: seen, reviewedPhotoCount: photos, availablePhotoCount: photos });
        const result = await f.evaluate(request(rows.map(row => row.id)));
        return { looks, live, result, picks: result.recommendations.map(row => row.listingId), changed: result.verifiedReviews?.map(row => row.listingId) };
    };
    const sound = await run([]);
    assert.deepEqual([sound.looks, sound.picks[0], sound.changed], [[id(1)], id(1), undefined], "a sound copy costs one look and stays");
    const next = await run([1]);
    assert.deepEqual([next.looks, next.picks[0], next.changed], [[id(1), id(2)], id(2), [id(1)]]);
    assert.ok(!next.picks.includes(id(1)), "a sound copy at about the same price replaces the creased one");
    assert.deepEqual((await run([1, 2, 3, 4])).looks, [id(1), id(2), id(3)], "three looks at most");
    assert.deepEqual((await run([1], { photos: 2 })).looks, [], "nothing more to see");
    assert.deepEqual((await run([1], { seen: [1, 2, 3] })).looks, [], "already graded from all of them");
    const failed = await run([1], { fail: true });
    assert.deepEqual([failed.looks, failed.picks[0]], [[id(1)], id(1)], "no new grade leaves the old one");
    // One pick that costs less than the best deal gets the look too, the cheapest with photos nobody graded from.
    const below = await run([1], { best: 4 });
    assert.deepEqual([below.looks, below.picks[0], below.picks.includes(id(1))], [[id(4), id(1)], id(4), false], "the creased cheaper one is no longer a pick");
    assert.deepEqual((await run([], { best: 4 })).looks, [id(4), id(1)], "only one more");
    assert.deepEqual((await run([], { best: 4, worn: 1 })).looks, [id(4), id(2)], "a damaged one has nothing left to lose");
    // The same search an hour later: the best deal was lost at its live read, and the next pick was shown without the look.
    const lost = await run([2], { gone: [1] });
    assert.deepEqual([lost.looks, lost.picks[0]], [[id(2), id(3)], id(3)], "the new best deal gets the look too");
    assert.deepEqual([lost.result.evaluatedListingIds.includes(id(1)), lost.result.excludedListingIds], [false, [id(1)]]);
    assert.equal(new Set(lost.live).size, lost.live.length, "no copy is read twice");
});

test("a very clean copy can't lead at a price its condition doesn't justify", async () => {
    // Rayquaza ex, Houndoom and Suicune, December 24 and 25: the AI led with the first one each time.
    for (const [prices, grades, leader] of [
        [[2524.99, 1906.05, 766.04, 605.49, 419.97], [9, 8, 6, 4, 4], 3], [[4007.63, 1002.05, 724.99], [9, 4, 3], 2], [[276.99, 137.34, 119], [9, 6, 4], 2],
        [[377.05, 350, 149.58], [8, 4, 2], 1], [[1191.22, 457.04], [8, 4], 1], [[486.98, 305.86], [6, 4], 1], [[300, 100], [8, 3], 1], [[300, 100], [4, 4], 2]] as const) {
        const rows = prices.map((price, i) => listing(i + 1, price)), f = fixture(rows, [...grades], { select: async () => ({ picks: rows.map(row => pick(row.id)) }) });
        const result = await f.evaluate(request(rows.map(row => row.id)));
        assert.equal(result.recommendations[0]!.listingId, id(leader), prices.join(" "));
        assert.equal(result.recommendations.length, Math.min(5, rows.length));
    }
    // Lugia 9/111, December 24: the lightly played $487 copy was the right first pick over a heavily played one at $232.
    const rows = [listing(1, 486.98), listing(2, 232.05)], f = fixture(rows, [6, 4], { select: async () => ({ picks: rows.map(row => pick(row.id)) }) });
    f.reviews.get(id(2))!.conditionAssessment!.condition = "heavily-played";
    assert.equal((await f.evaluate(request())).recommendations[0]!.listingId, id(1));
});

test("among near mint copies a higher grade leads for at most 15% more per grade", async () => {
    const lead = async (prices: number[], grades: number[], strong: number[] = []) => {
        const rows = prices.map((price, i) => listing(i + 1, price)), f = fixture(rows, grades, { select: async () => ({ picks: rows.map(row => pick(row.id)) }) });
        for (const n of strong) f.reviews.get(id(n))!.strongGrade = true;
        const { recommendations } = await f.evaluate(request(rows.map(row => row.id)));
        assert.equal(recommendations.length, Math.min(5, rows.length), "the dearer copy stays a pick");
        return recommendations[0]!.listingId;
    };
    // The AI led with the first copy each time. Mew VMAX, Umbreon and Kabutops were fair, Rayquaza ex paid 32% for one grade.
    assert.equal(await lead([16.14, 13.98], [10, 9]), id(2));
    assert.equal(await lead([16, 13.98], [10, 9]), id(1));
    assert.equal(await lead([32.98, 29.99], [10, 9]), id(1));
    assert.equal(await lead([4.48, 4.01], [9, 8]), id(1));
    assert.equal(await lead([2524.99, 1906.05], [9, 8]), id(2));
    // Exactly the limit is still fair, and three grades may cost 52% more.
    assert.equal(await lead([115, 100], [9, 8]), id(1));
    assert.equal(await lead([115.01, 100], [9, 8]), id(2));
    assert.equal(await lead([152, 100], [10, 7]), id(1));
    assert.equal(await lead([153, 100], [10, 7]), id(2));
    assert.equal(await lead([200, 160, 120], [10, 9, 8]), id(3), "the best value of several");
    // A grade from the first look earns no premium, and can't take the lead from a strong one.
    assert.equal(await lead([110, 100], [9, 8], [2]), id(2));
    assert.equal(await lead([200, 100], [9, 8], [1]), id(1));
    assert.equal(await lead([200, 100], [9, 8], [1, 2]), id(2));
});

test("a saved case passes, breaks, or is known to fail", () => {
    const rows = [listing(1, 100), listing(2, 180)], search = { ...criteria, condition: "any" as const }, number = (index: number) => id(index).split("|")[1]!;
    const saved: FindCase = { card: "Made-up Mewtwo", must: "The first copy leads", source: "This test", criteria: search, orders: [[1, 2].map(id)],
        copies: rows.map(details => ({ details, review: review(details) })) as FindCase["copies"], first: [number(1)] };
    const ask = (change: Partial<FindCase>) => checkCase({ ...saved, ...change });
    assert.deepEqual(ask({}), { card: "Made-up Mewtwo", faults: [], outcome: "passes" });
    assert.equal(ask({ knownFailing: true }).outcome, "fixed");
    const wrong = { first: [number(2)], worse: [number(1)] };
    assert.equal(ask(wrong).outcome, "broken");
    assert.equal(ask({ ...wrong, knownFailing: true }).outcome, "known failing");
    assert.match(ask({ first: [number(2)] }).faults[0]!, /nobody has judged/);
    assert.match(ask({ inFive: [number(9)] }).faults[0]!, /never compared/);
    // Pinsir 9/64, December 26: a copy its seller chose "Moderately played" for led a search for lightly played or better.
    const played = rows.map((details, index) => ({ ...details, ...(!index && { cardCondition: "Moderately played (Very good)" }) }));
    assert.equal(ask({ criteria: { ...search, condition: "lightly-played-or-better" }, first: [number(2)], copies: played.map(details => ({ details, review: review(details) })) as FindCase["copies"] }).outcome, "passes");
});
