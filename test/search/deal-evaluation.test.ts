import { clearStampArea } from "./printing-fixture.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { createDealEvaluator, parseDealSales, loadDealMarketComparisons, MARKET_CONTEXT_BUDGET_MS } from "../../server/search/deal-evaluation.ts";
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
            findings: [{ area: "edges", detail: grade >= 8 ? "Little visible edge whitening" : "Visible edge whitening", photoIndices: [2], severity: grade >= 8 ? "minor" : "moderate" }] },
        refreshedTerms: { price: details.price, shipping: 0, total: details.price, shippingDestination: "10001", checkedAt: at, availability: "ACTIVE" } };
}
const pick = (listingId: string, reasonCode = "quality-for-price", comparisonListingId: string | null = null, findingIndex: number | null = 0) => ({ listingId, reasonCode, comparisonListingId, findingIndex });
const request = (listingIds = [id(1), id(2)]) => ({ searchId, criteria, listingIds });

test("five supported choices can be ranked without requiring each alternative to beat the winner", async () => {
    const rows = Array.from({ length: 5 }, (_, index) => listing(index + 1, 100 + index));
    const f = fixture(rows, [8, 8, 8, 8, 8]);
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
        details: async (listingId: string) => rows.find(row => row.id === listingId)!, market: async () => [], prices: async () => null, everyPhoto: async () => null,
        // The second-opinion grade check confirms the saved grade unless a test says otherwise.
        verify: async (input: { listingId: string }) => reviews.get(input.listingId)! };
    return { evaluate: createDealEvaluator({ ...defaults, ...extra }), reviews, rows };
}

test("local capture preserves first pick, alternatives, and provider call counts", async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "rank-with-capture-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const capture = new BenchmarkEvidence(searchId, "new", root);
    async function rank(observe: boolean) {
        const rows = [listing(1, 20), listing(2, 30)], reads: string[] = [];
        const f = fixture(rows, [6, 8], {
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

test("Bellossom: a verified lightly played replacement precedes a damaged raw pick even when it costs more", async () => {
    const rows = [15.13, 26.49, 28.50].map((price, i) => listing(i + 1, price));
    const checked: string[] = [];
    const f = fixture(rows, [1, 6, 6], {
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

test("an unavailable final detail lookup retains other supported deals", async () => {
    const rows = [listing(1), listing(2)];
    const f = fixture(rows, [8, 8], { details: async (listingId: string) => {
        if (listingId === id(1)) throw new Error("Listing unavailable");
        return rows[1]!;
    } });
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
        verify: async () => { regrades++; throw new Error("same-model second look must not run"); } });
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
            finalist: async () => { checks++; return live ? { ...row, retrievedAt: at } : recovered; } });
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

test("raw finalist clock expires a recovered quote while other picks finish, without extra reads", async () => {
    for (const delay of [1_001, 1_000]) {
        const rows = Array.from({ length: 7 }, (_, i) => listing(i + 1, 100 + i));
        const reads: string[] = [];
        const start = Date.parse(at);
        let now = start;
        const f = fixture(rows, rows.map(() => 8), {
            now: () => new Date(now), summary: (key: string) => rows.find(row => row.id === key),
            finalist: async (key: string) => {
                reads.push(key);
                const row = rows.find(row => row.id === key)!;
                if (key === id(1)) return { ...row, retrievedAt: new Date(start - 299_000).toISOString() };
                if (key === id(4)) {
                    await new Promise<void>(resolve => setImmediate(resolve));
                    now += delay;
                }
                return { ...row, retrievedAt: new Date(now).toISOString() };
            },
        });
        const result = await f.evaluate(request(rows.map(row => row.id)));
        const expired = delay > 1_000;
        assert.deepEqual(result.recommendations.map(p => p.listingId),
            [1, 2, 3, 4, 5].slice(expired ? 1 : 0).map(id));
        assert.equal(result.recommendations[0]!.label, "best-overall");
        assert.equal(result.excludedListingIds.includes(id(1)), expired);
        assert.equal(result.evaluatedListingIds.includes(id(1)), !expired);
        assert.equal(result.evidence.some(e => e.listingId === id(1)), !expired);
        assert.deepEqual(reads.sort(), rows.slice(0, 5).map(row => row.id));
        assert.equal(result.checkedAt, new Date(now).toISOString());
    }
});

test("a sold or uncheckable finalist is never recommended, and one that costs more is shown at its new price", async () => {
    for (const kind of ["sold", "price", "error"] as const) {
        const row = listing();
        const held = { ...row, retrievedAt: new Date(Date.parse(at) - 12 * 60_000).toISOString(), fromSearchSummary: true };
        const f = fixture([row], [8], { summary: () => held,
            finalist: async () => { if (kind === "error") throw new Error("unavailable"); return { ...row, retrievedAt: at,
                availability: kind === "sold" ? "UNAVAILABLE" : "ACTIVE", price: kind === "price" ? 110 : row.price }; } });
        f.reviews.get(row.id)!.refreshedTerms!.checkedAt = held.retrievedAt;
        const result = await f.evaluate(request([row.id]));
        assert.deepEqual(result.recommendations.map(row => row.total), kind === "price" ? [110] : [], kind);
        assert.equal(result.status, kind === "price" ? "complete" : "insufficient-evidence");
    }
});

test("a damaged title cannot win on optimistic photos or suppress the next best offer", async () => {
    const cheap = { ...listing(1, 19.99), title: "Mewtwo 10/102 Holo Rare Base Set Unlimited Pokemon Damaged" };
    const other = listing(2, 32);
    const f = fixture([cheap, other], [6, 5]);
    assert.deepEqual((await f.evaluate(request())).recommendations.map(row => row.listingId), [other.id]);
    const fresh = fixture([other], [6], { finalist: async () => ({ ...other, cardCondition: "Damaged" }) });
    assert.equal((await fresh.evaluate(request([other.id]))).recommendations.length, 0);
});

test("one-sided galleries and repeated front shots cannot support a purchase recommendation", async () => {
    for (const side of ["front", "back"] as const) {
        const f = fixture([listing()], [6]);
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
        conditionNotes: ["Seller description: Card Notes: There is a crease that you can feel and see from the back top, but less noticeable from the front"] }) });
    const result = await f.evaluate(request([row.id]));
    assert.equal(result.recommendations.length, 0);
    assert.equal(result.status, "insufficient-evidence");
});

test("[critical:ink] Hitmonchan with ink on back cannot pass on an optimistic photo grade", async () => {
    for (const [suffix, expected] of [["No ink on back", 1], ["MP Ink on back", 0], ["Moderately PlayedInk on back", 0], ["Moderately PlayedNo ink on back", 1]] as const) {
        const base = listing(), row = { ...base, title: base.title + " " + suffix };
        const f = fixture([row], [7], { finalist: async () => ({ ...row, retrievedAt: at }) });
        assert.equal((await f.evaluate(request([row.id]))).recommendations.length, expected, suffix);
    }
});

test("[critical:peel] seller-disclosed peeling or tape on the card is withheld pending visual resolution", async () => {
    for (const [suffix, expected] of [["No small peel", 1], ["HP (Small Peel)", 0],
        ["HP POOR & TAPED", 0], ["Tape on back of card", 0], ["Sleeve taped for shipping", 1], ["Card is not taped", 1]] as const) {
        const base = listing(), row = { ...base, title: base.title + " " + suffix };
        const f = fixture([row], [7], { finalist: async () => ({ ...row, retrievedAt: at }) });
        assert.equal((await f.evaluate(request([row.id]))).recommendations.length, expected, suffix);
    }
});

test("[critical:creaseTitle] a seller title declaring a crease cannot become an optimistic recommendation", async () => {
    for (const [suffix, expected] of [["Small crease", 0], ["CREASED", 0], ["Crease on back", 0],
        ["No creases", 1], ["Crease-free", 1], ["Creased sleeve", 1]] as const) {
        const base = listing(), row = { ...base, title: base.title + " " + suffix };
        const f = fixture([row], [8], { finalist: async () => ({ ...row, retrievedAt: at }) });
        assert.equal((await f.evaluate(request([row.id]))).recommendations.length, expected, suffix);
        assert.equal(f.reviews.get(row.id)!.conditionAssessment!.grade, 8);
    }
});

test("[critical:disclosure] a disclosed crease needs a positive photo finding or wear a creased card can have, not a negated mention", async () => {
    const row = listing();
    for (const [detail, condition, expected] of [["No crease is visible; there is wear.", "lightly-played", 0], ["No crease is visible; there is heavy wear.", "moderately-played", 1], ["A crease crosses the back.", "damaged", 1]] as const) {
        const f = fixture([row], [8], { finalist: async () => ({ ...row, retrievedAt: at, conditionNotes: ["Seller description: There is a crease on the card"] }) });
        f.reviews.get(row.id)!.conditionAssessment!.condition = condition;
        f.reviews.get(row.id)!.conditionAssessment!.findings = [{ area: "back", detail, severity: "major", photoIndices: [2] },
            { area: "edges", detail: "Edge wear is visible.", severity: "moderate", photoIndices: [2] }];
        const result = await f.evaluate(request([row.id]));
        assert.equal(result.recommendations.length, expected, detail);
    }
});

test("a worn copy whose seller names a tiny crease stays in the running, and the buyer is told about it", async () => {
    // Milotic ex 398418511908, December 26: graded 4 at $399, it was left out while a $673.53 copy graded 4 became a pick.
    const base = listing(), row = { ...base, title: `${base.title} (Very Small Border Crease)` };
    const f = fixture([row], [4], { finalist: async () => ({ ...row, retrievedAt: at }) });
    f.reviews.get(row.id)!.conditionAssessment!.condition = "moderately-played";
    const result = await f.evaluate(request([row.id]));
    assert.deepEqual(result.recommendations.map(item => item.listingId), [row.id]);
    assert.match(result.verifiedReviews!.at(-1)!.conditionAssessment!.summary, /Seller mentions a crease or dent\.$/);
});

test("a finalist accounting failure stops comparison instead of being treated as a missing listing", async () => {
    const row = listing();
    const f = fixture([row], [8], { finalist: async () => { throw new EbayBudgetError("Accounting unavailable", "ACCOUNTING"); } });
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
    });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.equal(checks, 5);
    assert.equal(result.recommendations.length, 5);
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
    });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.equal(dispatched, 3);
    assert.equal((await budget.status(searchId))?.used, 30);
    assert.equal(result.recommendations.length, 3, "only actually checked finalists remain");
});

test("a sole eligible offer is shown without below-market or sales requirements", async () => {
    const { evaluate } = fixture([listing()], [8]);
    const result = await evaluate(request([id(1)]));
    assert.equal(result.recommendations[0]!.listingId, id(1)); assert.match(result.recommendations[0]!.reason, /only fully reviewed/);
});
test("saved photo identity survives wrong seller fields through final deal selection", async () => {
    const row = listing();
    row.title = "2021 Japanese Charizard Celebrations 4/102 1st Edition Non Holo PSA 9";
    row.condition = "Graded";
    row.aspects = { ...row.aspects, "Card Name": "Charizard", "Card Number": "4/102", Set: "Celebrations", Language: "Japanese", Finish: "Non Holo", Edition: "1st Edition", "Professional Grader": "PSA", Grade: "9", "Year Manufactured": "2021" };
    const f = fixture([row], [8]);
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
        const f = fixture([listing()], [8]);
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
        details: async () => assert.fail("wrong private criteria read details") });
    const result = await evaluate(request());
    assert.equal(result.status, "insufficient-evidence"); assert.deepEqual(result.evaluatedListingIds, []);
});
test("missing condition, initial-only evidence or unresolved printing cannot be a deal", async () => {
    for (const edit of [{ mode: "initial" }, { printingStatus: "unresolved" }, { printingStatus: "conflicting" }, { unresolvedFields: ["edition"] },
        { analysisOutcome: "invalid-response" }, { conditionAssessment: { ...review(listing()).conditionAssessment, condition: null } },
        { reviewedPhotoCount: 1 }, { conditionStatus: "not-reviewed" }]) {
        const f = fixture([listing()], [8]);
        Object.assign(f.reviews.get(id(1))!, edit);
        assert.equal((await f.evaluate(request([id(1)]))).status, "insufficient-evidence");
    }
});
test("seller changes, stale terms, different destination, ended offers and changed money reject the receipt", async () => {
    for (const edit of [{ title: "1999 Mewtwo 10/102 Base Set Unlimited Holo different photo notes" }, { price: 120 }, { shippingDestination: "90210" },
        { availability: "UNAVAILABLE" }, { seller: { username: "fixture", feedbackPercentage: 90, feedbackScore: 100 } }]) {
        const f = fixture([listing()], [8]);
        Object.assign(f.rows[0]!, edit);
        assert.equal((await f.evaluate(request([id(1)]))).recommendations.length, 0);
    }
    const f = fixture([listing()], [8]);
    f.reviews.get(id(1))!.refreshedTerms!.checkedAt = "2026-11-27T18:50:00Z";
    assert.equal((await f.evaluate(request([id(1)]))).recommendations.length, 0);
});
test("a raw copy whose corners and edges or back were not seen, or with low confidence, is never recommended", async () => {
    const rows = [listing(1, 75.57), listing(2, 205.73)];
    const f = fixture(rows, [8, 6]);
    const holder = f.reviews.get(id(1))!;
    holder.conditionAssessment!.findings = holder.conditionAssessment!.findings.map(finding =>
        ["corners", "edges"].includes(finding.area) ? { ...finding, severity: "unassessable" as const } : finding);
    holder.conditionAssessment!.findings.push({ area: "front", detail: "Front looks clean through the holder", photoIndices: [1], severity: "none-visible" });
    let result = await f.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(row => row.listingId), [id(2)]);
    assert.ok(result.excludedListingIds.includes(id(1)), "the hidden-corner copy stays among the checked copies, not deleted");
    const g = fixture(rows, [8, 6]);
    g.reviews.get(id(1))!.conditionAssessment!.confidence = "low";
    result = await g.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(row => row.listingId), [id(2)]);
    const h = fixture(rows, [8, 6]);
    h.reviews.get(id(1))!.conditionAssessment!.coverage.back = false;
    result = await h.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(row => row.listingId), [id(2)], "a copy whose back was not seen is not recommended");
});
test("cancellation while the prices load starts no further work", async () => {
    const controller = new AbortController();
    let marketCalls = 0;
    const { evaluate } = fixture(undefined, undefined, { market: async () => { marketCalls++; controller.abort(); return []; }, finalist: async () => assert.fail("a live read") });
    await assert.rejects(evaluate(request(), controller.signal), { name: "AbortError" });
    assert.equal(marketCalls, 1);
});
test("optional market timeout awaits provider settlement and then compares without sale context", async () => {
    const deadline = new AbortController(), parent = new AbortController();
    let settled = false, marketCalls = 0;
    const { evaluate } = fixture(undefined, undefined, {
        finalist: async (key: string) => { assert(settled); return listing(...(key === id(1) ? [1, 100] as const : [2, 180] as const)); },
        marketDeadline: (milliseconds: number) => { assert.equal(milliseconds, 15_000); assert.equal(milliseconds, MARKET_CONTEXT_BUDGET_MS); return deadline.signal; },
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
    assert.equal(result.status, "complete"); assert.equal(result.recommendations.length, 2);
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
    let active = 0, peak = 0;
    const rows = Array.from({ length: 200 }, (_, i) => listing(i + 1, 100 + i * 50));
    const { evaluate } = fixture(rows, rows.map((_, i) => Math.min(10, 4 + Math.floor(i / 3))), {
        details: async (listingId: string) => { active++; peak = Math.max(peak, active); await new Promise<void>(resolve => setImmediate(resolve)); active--; return rows.find(row => row.id === listingId)!; } });
    const result = await evaluate(request(rows.map(row => row.id)));
    assert.equal(peak, 4); assert.equal(sentComparisons.get(result)!.at(-1)!.copies.length, 200); assert.deepEqual(result.evaluatedListingIds, rows.map(row => row.id));
    assert.deepEqual(result.excludedListingIds, []);
});
test("a detail accounting failure stops scheduling and waits for already-started validations before returning", async () => {
    const started: string[] = [], completed: string[] = [], rows = Array.from({ length: 12 }, (_, i) => listing(i + 1, 100 + i));
    const { evaluate } = fixture(rows, undefined, { details: async (listingId: string) => {
        started.push(listingId);
        if (listingId === id(2)) throw new EbayBudgetError("provider accounting stopped");
        await new Promise<void>(resolve => setImmediate(resolve)); completed.push(listingId); return rows.find(row => row.id === listingId)!;
    } });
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

test("unavailable optional price data still permits the comparison", async () => {
    const f = fixture(undefined, undefined, {
        market: async () => { throw new Error("Price provider unavailable"); },
        prices: async () => { throw new Error("Price provider unavailable"); },
    });
    const result = await f.evaluate(request());
    assert.equal(result.recommendations.length, 2); assert.equal(result.status, "complete"); assert.match(result.notice, /context is unavailable/);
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
    assert.match(result.recommendations[0]!.reason, /\$406\.98 delivered/);
    assert.doesNotMatch(result.recommendations[0]!.reason, /worth|profit|resale|guarantee/i);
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

test("a new identity conflict removes a finalist even if the grade and findings did not change", async () => {
    const rows = [listing(1, 19), listing(2, 20)];
    const f = fixture(rows, [7, 7], {
        verifyEnabled: true,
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
    const rows = [listing(1, 100), listing(2, 110)];
    let corrected: ListingReview | undefined;
    const f = fixture(rows, [6, 8], {
        verifyEnabled: true,
        verify: async (input: { listingId: string }) => input.listingId === id(2) ? corrected! : f.reviews.get(input.listingId)! });
    const first = f.reviews.get(id(2))!;
    corrected = { ...first, conditionAssessment: { ...first.conditionAssessment!, condition: "lightly-played", grade: 5, cgcGrade: 5 } };
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.equal(result.recommendations[0]!.listingId, id(1), "the cheaper copy with the better corrected grade now leads");
    assert.deepEqual(result.verifiedReviews?.map(review => [review.listingId, review.conditionAssessment?.grade]), [[id(2), 5]]);
    assert.equal(result.evidence.find(row => row.listingId === id(2))!.key, dealEvidenceKey(corrected));
});

test("a failed enabled second-opinion check retains supported picks and reports the gap", async () => {
    const rows = [listing(1, 100), listing(2, 180)];
    let verified = 0;
    const f = fixture(rows, [6, 8], { verifyEnabled: true,
        verify: async () => { verified++; throw new Error("Provider unavailable"); } });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.ok(verified > 0); assert.equal(result.verificationLimited, true);
    assert.equal(result.recommendations.length, 2); assert.equal(result.verifiedReviews, undefined);
});

test("at equal grades the cheaper copy of the same printing is ranked first", async () => {
    const rows = [listing(1, 235.99), listing(2, 195.23)];
    const f = fixture(rows, [6, 6]);
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(row => row.listingId), [id(2), id(1)]);
});

test("every final pick gets exactly one second opinion, including copies that move into the picks", async () => {
    const rows = [listing(1, 100), listing(2, 180), listing(3, 150)];
    const verified: string[] = [];
    let round = 0;
    const f = fixture(rows, [6, 8, 7], {
        verifyEnabled: true,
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
    } });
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
        const f = fixture([row], [7], { finalist: async () => ({ ...row, retrievedAt: at, conditionNotes: ["Seller description: " + note + suffix] }) });
        assert.equal((await f.evaluate(request([row.id]))).recommendations.length, suffix ? 0 : 1, note + suffix);
    }
});

test("Zapdos: a finalist whose live listing names a crease drops out, and no weaker copy takes its place", async () => {
    const rows = Array.from({length: 8}, (_, i) => listing(i + 1, 100 + i * 10));
    const checked: string[] = [];
    const f = fixture(rows, rows.map(() => 8), {
        finalist: async (id: string) => {
            checked.push(id);
            const i = rows.findIndex(row => row.id === id);
            const row = { ...rows[i]!, retrievedAt: at };
            if (i === 0 || i === 5) row.conditionNotes = ["Card has a crease"];
            if (i === 1) row.price = 145;
            return row;
        },
    });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(p => p.listingId), [2,3,4,1].map(i => rows[i]!.id), "the one that costs more now is ordered again at its new price");
    assert.match(result.recommendations[0]!.headline!, /\$120\.00 delivered/);
    assert.equal(result.recommendations[0]!.difference, undefined);
    assert.ok(result.recommendations.slice(1).every(p => p.difference === "Same condition rating"));
    assert.equal(checked.length, new Set(checked).size);
    assert.deepEqual(new Set(result.excludedListingIds), new Set([0].map(i => rows[i]!.id)));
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
            finalist: async (key: string) => ({ ...rows.find(row => row.id === key)!, conditionNotes: ["Seller description: " + note] }),
        });
        const result = await f.evaluate(request());
        assert.equal(result.recommendations[0]?.listingId, id(reject ? 2 : 1), note);
        assert.equal(f.reviews.get(id(1))!.conditionAssessment!.condition, "near-mint");
        assert.ok(result.recommendations.some(row => row.listingId === id(2)));
    }
});

test("[critical:damage] a creased Dark Golbat is shown only below every sound copy, and only when a place is free", async () => {
    for (const count of [6, 5]) {
        const rows = [23.80, 19.99, 9.99, 24.99, 29.99, 30.24].slice(0, count).map((price, i) => listing(i + 1, price));
        const f = fixture(rows, [6, 5, 2, 6, 6, 7]);
        const a = f.reviews.get(id(3))!.conditionAssessment!;
        a.condition = "damaged";
        a.findings.push({ area: "front", severity: "major", photoIndices: [1], detail: "Diagonal crease across the lower text area." });
        const offered = (await f.evaluate(request(rows.map(row => row.id)))).recommendations.map(row => row.listingId);
        assert.equal(offered.length, 5);
        assert.equal(offered.indexOf(id(3)), count === 6 ? -1 : 4);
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
        ];
    }
}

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
    const expected = [1, 2, 3, 4, 5].map(id);
    for (const [i, order] of [rows, [...rows].reverse()].entries()) {
        const f = fixture(order, order.map(() => 7), {
            now: () => new Date(Date.parse(at) + i * 86400000),
        });
        for (const row of f.reviews.values()) row.refreshedTerms!.checkedAt = new Date(Date.parse(at) + i * 86400000).toISOString();
        const result = await f.evaluate(request(order.map(row => row.id)));
        assert.deepEqual(result.recommendations.map(row => row.listingId), expected);
    }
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

test("a copy whose shipping fell at its live read is compared again at the new price, not dropped", async () => {
    // Gengar 267850087686, December 24: 348 + 10.44 became 348 + 3.48 and the copy disappeared.
    for (const looks of [false, true]) {
        const rows = [1, 2, 3, 4, 5, 6].map(index => ({ ...listing(index, 100 + index), shipping: 10, images: [0, 1, 2].map(n => `https://i.ebayimg.com/images/g/c${index}p${n}/s-l1600.jpg`) }));
        const live: string[] = [];
        const f = fixture(rows, rows.map(() => 6), {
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
        const totals = sentComparisons.get(result)!.map(round => round.copies.find(copy => copy.id === id(3))!.total);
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
    for (const [title, condition] of [[" LP", "lightly-played"], ["", "near-mint"]] as const) for (const looks of [false, true]) {
        const rows = [1, 2, 3].map(index => ({ ...listing(index, 100 + index), ...(index === 1 && { title: listing(1, 101).title + title }), images: [0, 1, 2].map(n => `https://i.ebayimg.com/images/g/c${index}p${n}/s-l1600.jpg`) }));
        const live: string[] = [];
        const f = fixture(rows, [9, 8, 8], {
            finalist: async (listingId: string) => { live.push(listingId); return { ...rows.find(row => row.id === listingId)!, ...(listingId === id(1) && { copies: 4 }) }; },
            // All its photos still show a 9.
            everyPhoto: async (_search: string, listingId: string) => ({ ...f.reviews.get(listingId)!, strongGradePhotos: [1, 2, 3] }) });
        for (const [key, value] of f.reviews) f.reviews.set(key, { ...value, reviewedPhotoCount: 3, availablePhotoCount: 3, ...(looks && { strongGrade: true, strongGradePhotos: [1, 2] }) });
        const result = await f.evaluate(request(rows.map(row => row.id)));
        const held = result.verifiedReviews!.findLast(row => row.listingId === id(1))!;
        assert.equal(held.conditionAssessment!.condition, condition);
        assert.match(held.conditionAssessment!.summary, title ? /The seller calls it lightly played/ : /The seller has several of these/);
        assert.equal(result.recommendations[0]!.listingId, id(2), `${condition}, all photos ${looks}`);
        assert.equal(result.evidence.find(row => row.listingId === id(1))!.key, dealEvidenceKey(held), "the page accepts the lower grade");
        assert.equal(new Set(live).size, live.length, "no copy is read twice");
    }
});

test("a pick that is gone leaves its place empty, so no weaker copy fills in for it, and one copy is always shown", async () => {
    for (const gone of [[1], [3], [1, 2, 3, 4, 5]]) {
        const rows = [1, 2, 3, 4, 5, 6].map(index => listing(index, 100 + index)), live: string[] = [];
        const f = fixture(rows, rows.map(() => 6), {
            finalist: async (listingId: string) => { live.push(listingId); return { ...rows.find(row => row.id === listingId)!, ...(gone.some(n => id(n) === listingId) && { availability: "OUT_OF_STOCK" as const }) }; } });
        const result = await f.evaluate(request(rows.map(row => row.id)));
        assert.deepEqual(result.recommendations.map(row => row.listingId), gone.length === 5 ? [id(6)] : [1, 2, 3, 4, 5].filter(n => !gone.includes(n)).map(id));
        assert.equal(result.recommendations[0]!.label, "best-overall");
        assert.equal(new Set(live).size, live.length, "no copy is read twice");
    }
});

test("each copy is judged by what its card sells for in each condition, and the usual gaps stand in when no price is known", async () => {
    const rows = [listing(1, 60), listing(2, 100)], asked: string[] = [];
    // Alike by the usual gaps, the worn one is the better buy. This card's worn copies go for far less, so there it isn't.
    const leader = async (prices: Record<string, number> | null) => {
        const f = fixture(rows, [5, 9], { prices: async (exact: { edition: string; finish: string }) => { asked.push(`${exact.edition} ${exact.finish}`); return prices; } });
        f.reviews.get(id(1))!.conditionAssessment!.condition = "moderately-played";
        return (await f.evaluate(request())).recommendations[0]!.listingId;
    };
    assert.equal(await leader({ NM: 100, LP: 40, MP: 20, HP: 10, DMG: 5 }), id(2));
    assert.equal(await leader({ NM: 100, LP: 95, MP: 90, HP: 85, DMG: 80 }), id(1));
    assert.ok(await leader(null));
    assert.deepEqual(asked, Array(3).fill("unlimited holo"), "one lookup a printing");
});

test("a back edge obscured by a stand on white cannot establish a full near-mint premium", async () => {
    const { rawOffer } = await import("../../server/search/deal-evaluation.ts");
    const row = review(listing(), 8);
    row.refreshedTerms = { price: 100, total: 100, shipping: 0 };
    assert.equal(rawOffer(row, "seller")?.limitedViews, false);
    const limited = rawOffer({ ...row, backBorderRisk: "interrupted" }, "seller");
    assert.equal(limited?.limitedViews, true);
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
        finalist: async (key) => { reads++; return rows.find(r => r.id === key); } });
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

function labelledPicks(labels: string[], order: number[], search = criteria) {
    const rows = labels.map((_,i) => listing(i + 1, 1.49));
    const checked: string[] = [];
    const f = fixture(rows, rows.map(() => 6), {
        context: async (_search: string, listingId: string) => ({ criteria: search, review: f.reviews.get(listingId)! }),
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

test("Koga's Beedrill 9/132: the $35 near mint copy leads, over the dearer 9 the comparison put first and the cheap one called LP",
    { todo: "The chances don't yet count that two photos show less of a card than ten do." }, async () => {
    // The live search that was right, December 26, at its prices and photo grades.
    const rows = [[42.99, "NM"], [35, "NM"], [22, "LP"], [19.99, "MP"]].map(([price, word], i) => ({ ...listing(i + 1, Number(price)), title: `${listing(i + 1, 1).title} ${word}` }));
    const f = fixture(rows, [9, 8, 7, 4]);
    for (const [key, value] of f.reviews) f.reviews.set(key, { ...value, strongGrade: true });
    const result = await f.evaluate(request(rows.map(row => row.id)));
    assert.deepEqual(result.recommendations.map(row => row.listingId), [2, 1, 3, 4].map(id));
});

test("a seller's better condition words never change the order of the picks", async () => {
    const nm = "Near mint or better", lp = "Lightly played (Excellent)";
    const run = async (labels: string[], prices: number[], title = "") => {
        const f = labelledPicks(labels, labels.map((_, i) => i + 1));
        for (const [i, row] of f.rows.entries()) {
            row.price = prices[i]!;
            if (!i) row.title += title;
            const saved = f.reviews.get(row.id)!;
            saved.refreshedTerms!.price = saved.refreshedTerms!.total = row.price;
            saved.sourceFingerprint = listingSourceFingerprint(row);
        }
        return (await f.run()).recommendations;
    };
    // The seller's own lower word does count: with the same photos, that copy can't turn out near mint.
    assert.equal((await run([lp, "", ""], [1.49, 1.49, 1.49])).at(-1)!.listingId, id(1));
    // An exact tie, and a cheaper copy its seller praises more, with the app grading every copy the same.
    for (const prices of [[1.49, 1.49, 1.49], [1.49, 2.49, 3.49]]) {
        const plain = (await run(["", "", ""], prices)).map(p => p.listingId);
        assert.equal(plain.length, 3);
        for (const labels of [[nm, "", ""], ["", nm, ""], [nm, nm, ""]]) {
            const picks = await run(labels, prices);
            assert.deepEqual(picks.map(p => p.listingId), plain);
            // The label itself still reaches the page, for reference.
            for (const pick of picks) assert.equal(pick.sellerCondition ?? "", labels[[1, 2, 3].findIndex(n => id(n) === pick.listingId)]);
        }
        assert.deepEqual((await run(["", "", ""], prices, " NM")).map(p => p.listingId), plain);
    }
});

test("a seller's Heavily played read only at the last price check still lowers the copy", async () => {
    // Machamp 307321554816, December 25: the best pick said "Moderately played" beside its seller's "Heavily played (Poor)".
    const shown = async (labels: string[], prices: number[], condition: typeof criteria.condition = "any") => {
        const search = { ...criteria, condition }, f = labelledPicks(labels, labels.map((_, i) => i + 1), search);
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
            return [row.listingId, review.conditionAssessment!.condition, review.photoAssessment?.condition];
        }), checked: f.checked };
    };
    const hp = "Heavily played (Poor)", lp = "Lightly played (Excellent)";
    const tie = await shown([hp, lp, lp], [1.49, 1.49, 1.49]);
    assert.deepEqual(tie.picks.map(row => row[0]), [id(2), id(3), id(1)], "it no longer leads at the same price");
    assert.deepEqual(tie.picks[2]!.slice(1), ["heavily-played", "lightly-played"], "the photo condition is kept beside it");
    assert.equal(new Set(tie.checked).size, tie.checked.length, "no copy is read twice");
    // Every seller says it: no pick is lost.
    assert.deepEqual((await shown([hp, hp, hp], [1.49, 2.49, 3.49])).picks.map(row => row[1]), ["heavily-played", "heavily-played", "heavily-played"]);
    // It doesn't fit a search for lightly played or better.
    assert.deepEqual((await shown([hp, lp, lp], [1.49, 1.49, 1.49], "lightly-played-or-better")).picks.map(row => row[0]), [id(2), id(3)]);
});

test("every shown copy is graded from all its photos before the order is final, and a crease that turns up moves its copy down", async () => {
    // Dark Alakazam 147462429396, December 24: the best deal had a crease that shows in its second photo, but was graded from two others.
    const run = async (creased: number[], { photos = 3, seen = [1, 2], fail = false, gone = [] as number[] } = {}) => {
        const rows = [1, 2, 3, 4, 5].map(index => ({ ...listing(index, 100 + index), images: Array.from({ length: photos }, (_, n) => `https://i.ebayimg.com/images/g/c${index}p${n}/s-l1600.jpg`) }));
        const looks: string[] = [], live: string[] = [];
        const f = fixture(rows, rows.map(() => 6), {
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
    const all = [1, 2, 3, 4, 5].map(id), sorted = (looks: string[]) => [...looks].sort();
    const sound = await run([]);
    assert.deepEqual([sorted(sound.looks), sound.picks, sound.changed], [all, all, undefined], "sound copies keep their places");
    const next = await run([1]);
    assert.deepEqual([sorted(next.looks), next.picks, next.changed], [all, [2, 3, 4, 5, 1].map(id), [id(1)]], "a creased one is shown last, with nothing else to show");
    assert.deepEqual((await run([1], { photos: 2 })).looks, [], "nothing more to see");
    assert.deepEqual((await run([1], { seen: [1, 2, 3] })).looks, [], "already graded from all of them");
    const failed = await run([1], { fail: true });
    assert.deepEqual([sorted(failed.looks), failed.picks[0]], [all, id(1)], "no new grade leaves the old one");
    // The same search an hour later: the best deal was lost at its live read, and the next pick was shown without the look.
    const gone = await run([2], { gone: [1] });
    assert.deepEqual([sorted(gone.looks), gone.picks], [[2, 3, 4, 5].map(id), [3, 4, 5, 2].map(id)], "the new best deal gets the look too");
    assert.deepEqual([gone.result.evaluatedListingIds.includes(id(1)), gone.result.excludedListingIds], [false, [id(1)]]);
    assert.equal(new Set(gone.live).size, gone.live.length, "no copy is read twice");
});

test("a saved case passes, breaks, or is known to fail", () => {
    const rows = [listing(1, 100), listing(2, 180)], search = { ...criteria, condition: "any" as const }, number = (index: number) => id(index).split("|")[1]!;
    const saved: FindCase = { card: "Made-up Mewtwo", must: "The first copy leads", source: "This test", criteria: search,
        copies: rows.map(details => ({ details, review: review(details) })) as FindCase["copies"], first: [number(1)] };
    const ask = (change: Partial<FindCase>) => checkCase({ ...saved, ...change });
    assert.deepEqual(ask({}), { card: "Made-up Mewtwo", faults: [], outcome: "passes" });
    assert.equal(ask({ knownFailing: true }).outcome, "fixed");
    const wrong = { first: [number(2)], worse: [number(1)] };
    assert.equal(ask(wrong).outcome, "broken");
    assert.equal(ask({ ...wrong, knownFailing: true }).outcome, "known failing");
    assert.match(ask({ first: [number(2)] }).faults[0]!, /nobody has judged/);
    assert.deepEqual(ask({ first: [], notSettled: true }), { card: "Made-up Mewtwo", faults: [`$100 (${number(1)}) leads`], outcome: "not settled" });
    assert.match(ask({ inFive: [number(9)] }).faults[0]!, /never compared/);
    // Pinsir 9/64, December 26: a copy its seller chose "Moderately played" for led a search for lightly played or better.
    const played = rows.map((details, index) => ({ ...details, ...(!index && { cardCondition: "Moderately played (Very good)" }) }));
    assert.equal(ask({ criteria: { ...search, condition: "lightly-played-or-better" }, first: [number(2)], copies: played.map(details => ({ details, review: review(details) })) as FindCase["copies"] }).outcome, "passes");
});
