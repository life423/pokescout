// Offline visual QA only. The real queue runs against loopback fixtures.
// Build the client first; run: node --import tsx test/manual/card-search-preview.ts
// Gallery rotation regression: open a fixture listing's enlarged photo at 320 x 568.
// Zoom to 300% and drag a recognizable detail near the top left into view.
// Rotate to 568 x 320 and back without touching Fit. The same detail should stay
// in view at 300%, both axes should still pan, and Fit should show the whole photo.
import express from "express";
import path from "node:path";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import catalog from "../../client/src/popular-cards.json" with { type: "json" };
import type { CardSearchRequest, CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ConditionAssessment, ListingOfferRefresh, ListingReview } from "../../shared/listing-review.ts";
import { rankSlabs } from "../../server/search/graded/rank.ts";
import { runGradedSelection } from "../../server/search/graded/run.ts";
import { dealCriteriaKey, dealEvidenceKey, supportedReview, type DealEvaluation } from "../../shared/deals.ts";

// Public photos previously observed in the local acceptance check. They are
// illustration-only: all identities, condition estimates and prices below are
// invented TEST FIXTURES, never a valuation of these pictured cards.
const publicPhotos = [
    "https://i.ebayimg.com/images/g/FacAAeSwQXxq-8Ir/s-l1600.jpg",
    "https://i.ebayimg.com/images/g/N78AAeSwKpJq-8Ir/s-l1600.jpg",
    "https://i.ebayimg.com/images/g/e4gAAeSwziRq-8Ir/s-l1600.jpg",
];
const failedPhoto = "https://unavailable-offline-fixture.ebayimg.com/photo.jpg";
const fingerprint = (id: string) => `offline-test-photos-v3:${id}`;
const pause = (milliseconds: number) => new Promise(resolve => setTimeout(resolve, milliseconds));
const imageFailure = (name: string) => /(?:photo|image) fail/i.test(name);
const fixtureSpecs = [
    { price: 20, shipping: 2, condition: "lightly-played", grade: 6, label: "cheaper copy" },
    { price: 29, shipping: 0, condition: "near-mint", grade: 8, label: "near-mint estimate" },
    { price: 48, shipping: 0, condition: "mint", grade: 9, label: "highest photo grade" },
    { price: 10, shipping: null, condition: "moderately-played", grade: 4, label: "unquoted shipping" },
] satisfies { price: number; shipping: number | null; condition: ConditionAssessment["condition"]; grade: number; label: string }[];
const fixtureIndex = (id: string) => Math.max(0, Math.min(fixtureSpecs.length - 1, Number(id.split("-").at(-1)) - 1 || 0));
function fixtureListing(id: number, query: string, full = false): SearchListing {
    const spec = fixtureSpecs[id - 1] ?? fixtureSpecs[0];
    const checkedAt = new Date().toISOString();
    const images = full ? [...publicPhotos, ...(imageFailure(query) ? [failedPhoto] : [])] : publicPhotos.slice(0, 1);
    return { id: `test-fixture-${id}`, title: `TEST FIXTURE ${id} - ${/mislabeled/i.test(query) ? "Charizard 4/102" : query} - ${spec.label}; not an offer`,
        url: "https://www.ebay.com/itm/000000000000", image: images[0] ?? null, images,
        price: spec.price, shipping: spec.shipping, total: spec.shipping === null ? null : spec.price + spec.shipping,
        condition: `TEST FIXTURE - seller-stated ${spec.condition}`, seller: { username: "TEST-FIXTURE-SELLER", feedbackPercentage: 99.8, feedbackScore: 100 },
        checkedAt, detailsCheckedAt: full ? checkedAt : null, detailStatus: full ? "refreshed" : "summary",
        sourceFingerprint: fingerprint(`test-fixture-${id}`), match: "candidate",
        reasons: spec.shipping === null ? [...(!full ? ["Listing details have not been refreshed."] : []), "TEST FIXTURE: shipping is unknown and cannot rank as free."] : ["English language is not confirmed in item specifics."] };
}
function fixtureTerms(id: string): NonNullable<ListingReview["refreshedTerms"]> {
    const spec = fixtureSpecs[fixtureIndex(id)];
    return { price: spec.price, shipping: spec.shipping, total: spec.shipping === null ? null : spec.price + spec.shipping,
        shippingDestination: "12345", checkedAt: new Date().toISOString(), availability: "ACTIVE" };
}

const app = express();
const dist = path.resolve(import.meta.dirname, "../../client/dist");
const searches = new Map<string, { criteria: CardSearchRequest; reports: Map<string, ListingReview>; data?: CardSearchResponse }>();
let failNext = false;
app.use(express.json({ limit: "4kb" }));
app.use("/api", (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
app.get("/qa/fail-next", (_req, res) => { failNext = true; res.json({ ok: true, fixture: true }); });
app.get("/api/shipping-destination", (_req, res) => res.json({ zip: "12345" }));
app.get("/api/account", (_req, res) => res.json({ signInRequired: false, available: false, account: null, searches: null }));
app.post("/api/card-search/details", async (req, res) => {
    const name = String(req.body.criteria?.name ?? "Mewtwo");
    if (req.body.quoteOnly) {
        const listing = fixtureListing(fixtureIndex(String(req.body.listingId)) + 1, name, true);
        return res.json({ ...listing, gradedQuote: listing.total === null ? "unavailable" : "available" });
    }
    if (/gallery error/i.test(name)) return res.status(503).json({ error: "TEST FIXTURE: gallery unavailable. Retry loading photos to test recovery." });
    await new Promise(resolve => setTimeout(resolve, /gallery slow/i.test(name) ? 5_000 : 650));
    if (!res.destroyed) res.json(fixtureListing(fixtureIndex(String(req.body.listingId)) + 1, name, true));
});
app.post("/api/card-search/refresh", async (req, res) => {
    const name = String(req.body.criteria?.name ?? "");
    if (/refresh error/i.test(name)) return res.status(503).json({ error: "TEST FIXTURE: current offer refresh failed; review evidence is retained." });
    const listingId = String(req.body.listingId);
    const result: ListingOfferRefresh = { listingId, sourceFingerprint: fingerprint(listingId), offerAvailable: true,
        refreshedTerms: fixtureTerms(listingId), reasons: [] };
    res.json(result);
});
app.post("/api/card-search/review", async (req, res) => {
    const name = String(req.body.criteria?.name ?? "");
    const saved = searches.get(String(req.body.searchId));
    if (!saved) return res.status(404).json({ error: "TEST FIXTURE: run a search first." });
    const graded = saved.criteria.grader && saved.criteria.grader !== "raw" ? saved.criteria.grader : null;
    const deep = Boolean(graded) || req.body.mode === "deep";
    if (deep && /budget limit/i.test(name) && fixtureIndex(req.body.listingId) === 1)
        return res.status(409).json({ failureScope: "limit", error: "The photo review budget has been reached." });
    if (failNext || /review error/i.test(name) || deep && /condition error/i.test(name)) {
        failNext = false; return res.status(503).json({ error: "TEST FIXTURE: this assessment could not finish. Saved evidence and the listing are retained." });
    }
    await pause(/review slow/i.test(name) ? 5_000 : deep ? 1_200 : 900);
    const conflict = /review conflict/i.test(name);
    const unclear = /review unclear/i.test(name);
    const conditionUnknown = deep && /review condition/i.test(name);
    const spec = fixtureSpecs[fixtureIndex(String(req.body.listingId))];
    // Different sample order verifies evidence indices map to the full gallery.
    const inspected = deep ? publicPhotos : [publicPhotos[2]!, publicPhotos[0]!];
    const frontIndex = deep ? 1 : 2;
    const requestedCondition = String(req.body.criteria?.condition ?? "any");
    const conditionMismatch = deep && (requestedCondition === "near-mint" && spec.grade < 7 || requestedCondition === "lightly-played" && spec.condition !== "lightly-played");
    const failedPhotos = deep && imageFailure(name) ? 1 : 0;
    const identityConfirmed = !conflict && !unclear;
    const complete = identityConfirmed && (!deep || !conditionUnknown && !failedPhotos);
    const actualName = /mislabeled/i.test(name) ? "Blastoise" : name;
    const review: ListingReview = {
        listingId: req.body.listingId, checkedAt: new Date().toISOString(),
        verdict: conflict ? "conflicting-evidence" : unclear ? "unclear" : "likely-match",
        summary: `TEST FIXTURE: ${conflict ? "The photo number conflicts with the requested card." : unclear ? "The collector number is too blurry to read." : "The title and readable card details support the selected printing."} Reviewed the submitted search for ${name}.`,
        observations: [
            { field: "name", value: actualName, source: "photo", photoIndex: frontIndex, evidence: "TEST FIXTURE: readable name at the top of the card.", relation: "supports" },
            { field: "number", value: conflict ? "99/999" : String(req.body.criteria?.number || "10/102"), source: "photo", photoIndex: frontIndex, evidence: "TEST FIXTURE: number printed at the lower right.", relation: conflict ? "conflicts" : "supports" },
            { field: "number", value: /mislabeled/i.test(name) ? "4/102" : String(req.body.criteria?.number || "10/102"), source: "title", photoIndex: null,
                evidence: "TEST FIXTURE: collector number stated in the seller title.", relation: /mislabeled/i.test(name) ? "inconclusive" : "supports", ...(/mislabeled/i.test(name) && { supersededByPhoto: true }) },
            ...(/mislabeled/i.test(name) ? [{ field: "name" as const, value: "Charizard", source: "title" as const, photoIndex: null,
                evidence: "TEST FIXTURE: Charizard in the seller title.", relation: "inconclusive" as const, supersededByPhoto: true }] : []),
            { field: "language", value: "English", source: "photo", photoIndex: frontIndex, evidence: "TEST FIXTURE: readable English attack text.", relation: "supports" },
            { field: "edition", value: String(req.body.criteria?.edition || "unlimited"), source: "title", photoIndex: null, evidence: "TEST FIXTURE: edition is stated in the title, not established from the photo.", relation: "supports" },
        ],
        warnings: [], photos: inspected.map((url, index) => ({ index: index + 1, url })),
        limitations: "TEST FIXTURE: all condition estimates are invented for UI testing.",
        mode: deep ? "deep" : "initial", reviewStatus: complete ? "complete" : "insufficient-evidence", analysisOutcome: "assessed",
        reviewStage: deep ? "condition" : "identity", identityStatus: identityConfirmed ? "confirmed" : conflict ? "conflicting" : "unresolved",
        identityAnalysis: deep ? "full-photo-assessment" : "standard", identityTriage: conflict ? "rejected" : "plausible",
        conditionStatus: !deep ? "not-reviewed" : complete ? "complete" : "insufficient-evidence", printingStatus: "supported", needsFullReview: !deep && !conflict,
        unresolvedFields: identityConfirmed ? [] : ["number"], duplicatePhotos: [],
        availablePhotoCount: publicPhotos.length + Number(imageFailure(name)), reviewedPhotoCount: inspected.length,
        photoCoverage: { attempted: inspected.length + failedPhotos, failed: failedPhotos, omitted: deep ? 0 : 1 + Number(imageFailure(name)), duplicates: 0 },
        sourceFingerprint: fingerprint(String(req.body.listingId)),
        ...(deep && { conditionAssessment: { condition: conditionUnknown ? null : spec.condition, grade: conditionUnknown ? null : spec.grade, cgcGrade: conditionUnknown ? null : spec.grade + 0.5,
            summary: `TEST FIXTURE: ${conditionUnknown ? "The available photo detail is insufficient for a condition estimate." : "The complete usable seller gallery supports this illustrative condition estimate."}`,
            confidence: conditionUnknown ? "low" : "medium", coverage: { front: true, back: !conditionUnknown, surface: !conditionUnknown },
            findings: [{ area: "front", detail: "TEST FIXTURE: no visible crease across the front.", photoIndices: [1], severity: "none-visible" },
                { area: "back", detail: `TEST FIXTURE: ${spec.grade < 7 ? "Visible edge whitening on the back." : "Little visible whitening on the back."}`, photoIndices: [2], severity: spec.grade < 7 ? "moderate" : "minor" },
                { area: "surface", detail: "TEST FIXTURE: the closer view supports the surface finding.", photoIndices: [3], severity: "none-visible" }] } satisfies ConditionAssessment }),
        eligibleForComparison: deep && complete && !conditionMismatch && spec.shipping !== null,
        remainingQuestions: conflict ? ["The photo number conflicts with your card."] : unclear ? ["The card number is unreadable."] : conditionUnknown ? ["The photos do not support a condition estimate."] : failedPhotos ? ["One seller photo could not be assessed."] : conditionMismatch ? ["TEST FIXTURE: visible wear does not meet the selected condition."] : spec.shipping === null ? ["Shipping cost needs confirmation."] : [],
        resolvedQuestions: [{ field: "language", question: "English language is not confirmed in item specifics.", answer: "English", source: "photo", photoIndex: frontIndex, evidence: "TEST FIXTURE: English attack text." }],
        resolvedIdentity: identityConfirmed ? [
            { field: "name", value: actualName, source: "photo", photoIndices: [frontIndex], evidence: "TEST FIXTURE: independently read printed name.", sellerCorrections: /mislabeled/i.test(name) ? ["Charizard in the seller title"] : [] },
            { field: "number", value: String(req.body.criteria?.number || "10/102"), source: "photo", photoIndices: [frontIndex], evidence: "TEST FIXTURE: independently read full collector number.", sellerCorrections: /mislabeled/i.test(name) ? ["4/102 in the seller title"] : [] },
            { field: "set", value: String(req.body.criteria?.set || "Base Set"), source: "photo", photoIndices: [frontIndex], evidence: "TEST FIXTURE: original printing features.", sellerCorrections: [] },
            { field: "edition", value: String(req.body.criteria?.edition || "unlimited"), source: "photo", photoIndices: [frontIndex], evidence: "TEST FIXTURE: edition features.", sellerCorrections: [] },
        ] : [],
        refreshedTerms: fixtureTerms(String(req.body.listingId)),
    };
    if (graded) {
        const grade = saved.criteria.grade!;
        review.conditionStatus = "not-required";
        delete review.conditionAssessment;
        review.slabLabel = { grader: graded, grade, photoIndex: frontIndex, edition: "unlimited", finish: "holo" };
        for (const field of ["grader", "grade"] as const) {
            const value = review.slabLabel[field], evidence = "TEST FIXTURE grading label";
            review.resolvedIdentity!.push({ field, value, evidence, source: "photo", photoIndices: [frontIndex], sellerCorrections: [] });
            review.observations.push({ field, value, evidence, source: "photo", photoIndex: frontIndex, relation: "supports" });
        }
    }
    saved.reports.set(review.listingId, review);
    if (!res.destroyed) res.json(review);
});
app.post("/api/card-search/deals", async (req, res) => {
    const saved = searches.get(String(req.body.searchId));
    if (!saved) return res.status(404).json({ error: "TEST FIXTURE: search no longer exists." });
    const name = saved.criteria.name;
    await pause(/deal slow/i.test(name) ? 5_000 : 800);
    if (/deal error/i.test(name)) return res.status(503).json({ error: "TEST FIXTURE: final comparison is unavailable. Assessed offers are retained." });
    const requested: string[] = Array.isArray(req.body.listingIds) ? req.body.listingIds : [];
    const rows = requested.flatMap(id => { const report = saved.reports.get(id); return report && supportedReview(report, saved.criteria, true) ? [report] : []; });
    const order = [1, 0, 2, 3];
    const picks = [...rows].sort((a, b) => order.indexOf(fixtureIndex(a.listingId)) - order.indexOf(fixtureIndex(b.listingId))).slice(0, 3);
    const decision: DealEvaluation = { status: picks.length ? "complete" : "insufficient-evidence", searchId: req.body.searchId,
        criteriaKey: dealCriteriaKey(saved.criteria), shippingDestination: "12345", checkedAt: new Date().toISOString(), basis: "current-offer-comparison",
        recommendations: saved.criteria.grader && saved.criteria.grader !== "raw" ? rankSlabs(rows) : picks.map((report, index) => ({ listingId: report.listingId, label: index === 0 ? "best-overall" : "good-deal",
            reason: `TEST FIXTURE: ${index === 0 ? "Little visible back-edge wear supports this balanced choice" : "A useful price and condition alternative"}. AI estimated ${report.conditionAssessment?.grade}/10 at $${report.refreshedTerms!.total!.toFixed(2)} total.`,
            sourceFingerprint: report.sourceFingerprint!, total: report.refreshedTerms!.total! })),
        evaluatedListingIds: rows.map(report => report.listingId), excludedListingIds: requested.filter(id => !rows.some(report => report.listingId === id)),
        evidence: rows.map(report => ({ listingId: report.listingId, key: dealEvidenceKey(report) })), marketComparisons: [], notice: "TEST FIXTURE: invented condition and price comparison; no providers were called." };
    if (!res.destroyed) res.json(decision);
});
app.post("/api/card-search/chat", async (req, res) => {
    const report = searches.get(String(req.body.searchId))?.reports.get(String(req.body.listingId));
    if (!report) return res.status(409).json({ error: "TEST FIXTURE: assess this listing before asking about it." });
    const question = String(req.body.question ?? "");
    await pause(/slow/i.test(question) ? 5_000 : 600);
    if (/error/i.test(question)) return res.status(503).json({ error: "TEST FIXTURE: the answer could not load. Please retry." });
    const back = report.photos.find(photo => photo.url === publicPhotos[1]);
    if (!res.destroyed) res.json({ listingId: report.listingId, sourceFingerprint: report.sourceFingerprint, checkedAt: report.checkedAt,
        answer: report.slabLabel ? `TEST FIXTURE: The photographed label reads ${report.slabLabel.grader} ${report.slabLabel.grade}.` : report.conditionAssessment ? `TEST FIXTURE: the saved assessment estimates ${report.conditionAssessment.grade ?? "no supported number"}/10. The cited back photo shows the edge-wear finding used for this illustrative assessment.` : "TEST FIXTURE: the card identity is confirmed. Its condition has not been assessed yet.",
        photoIndices: [back?.index ?? report.photos[0]?.index].filter(Number.isInteger) });
});
app.post("/api/card-search/interpret", async (req, res) => {
    const input = String(req.body?.input ?? "");
    if (input === "Daily limit") return res.status(402).json({ reason: "budget", error: "Today's AI budget is used up. Searches resume at midnight Central." });
    if (input === "Plan check") return res.json({ input, criteria: { name: input }, preparationId: "offline-plan", year: null,
        source: "local", requiresReview: false, catalogStatus: "skipped", choices: [], notes: [] });
    if (input === "AI error") return res.status(503).json({ error: "TEST FIXTURE: AI unavailable. Your search details are preserved; try again." });
    if (input.startsWith("Slow AI")) await new Promise(resolve => setTimeout(resolve, 5_000));
    if (/blastoise/i.test(input)) {
        return res.json({ input, criteria: { name: /budget limit/i.test(input) ? "Blastoise budget limit" : /mislabeled/i.test(input) ? "Blastoise mislabeled" : "Blastoise", year: 1999, number: "2/102", set: "Base Set", edition: "unlimited", finish: "holo", grader: "raw", ...req.body.overrides },
            source: "local", year: 1999, requiresReview: false, catalogStatus: "matched", notes: [], choices: [{ catalogId: "base1-2", name: "Blastoise", number: "2/102", set: "Base Set", year: 1999, finishes: ["holo"], edition: "unlimited",
                image: "https://assets.tcgdex.net/en/base/base1/2/high.png", provider: "TCGdex", sourceUrl: "https://api.tcgdex.net/v2/en/cards/base1-2" }] });
    }
    if (/mewtwo/i.test(input)) {
        const exact = req.body.overrides?.number === "10/102" && /^base set$/i.test(req.body.overrides?.set ?? "");
        const choices = [
                { catalogId: "base1-10", name: "Mewtwo", number: "10/102", set: "Base Set", year: 1999, finishes: ["holo"], image: "https://assets.tcgdex.net/en/base/base1/10/low.webp", provider: "TCGdex", sourceUrl: "https://api.tcgdex.net/v2/en/cards/base1-10" },
                { catalogId: "basep-3", name: "Mewtwo", number: "3", set: "Wizards Black Star Promos", year: 1999, finishes: ["non-holo"], sourceUrl: "https://api.tcgdex.net/v2/en/cards/basep-3" },
            ];
        if (!res.destroyed) res.json({ input, criteria: { name: "Mewtwo", year: 1999, edition: "unlimited", finish: exact ? "holo" : "any", ...req.body.overrides },
            source: "ai", year: 1999, requiresReview: !exact, catalogStatus: exact ? "matched" : "ambiguous", choices: exact ? choices.slice(0, 1) : choices,
            notes: ["TEST FIXTURE: choose a card to check selection and budget preservation."] });
        return;
    }
    const review = /1999|Slow AI/.test(input);
    if (!res.destroyed) res.json({ input, criteria: review ? { name: "Charizard", year: 1999, number: "4/102", set: "Base Set", finish: "holo", grader: "raw", grade: "", ...req.body.overrides } : { name: input, ...req.body.overrides },
        source: review ? "ai" : "local", year: review ? 1999 : null, requiresReview: false,
        catalogStatus: review ? "matched" : "skipped", choices: review ? [{ catalogId: "base1-4", name: "Charizard", number: "4/102", set: "Base Set", year: 1999, finishes: ["holo"], sourceUrl: "https://api.tcgdex.net/v2/en/cards/base1-4" }] : [],
        notes: review ? ["TEST FIXTURE: Set and card number checked against the catalog.", "Base Set has different editions. Choose Unlimited, Shadowless or 1st Edition to compare the same printing."] : [] });
});
app.post("/api/card-search", async (req, res) => {
    if (req.body.name === "Plan check") return res.status(req.body.preparationId === "offline-plan" ? 402 : 409)
        .json({ error: req.body.preparationId === "offline-plan" ? "TEST FIXTURE: Preparation linked to listing search." : "TEST FIXTURE: Missing preparation." });
    const query = typeof req.body?.name === "string" ? req.body.name.trim() : "Pikachu";
    if (query.toLowerCase() === "error") {
        res.status(503).json({ error: "TEST FIXTURE: eBay is unavailable. Try again shortly. No provider was called." });
        return;
    }
    if (query.toLowerCase() === "slow" || query === "Mewtwo") await new Promise(resolve => setTimeout(resolve, 5_000));
    const checkedAt = new Date().toISOString();
    const empty = query.toLowerCase() === "empty";
    // Enter Search partial with number/set/finish to exercise the exact-search
    // completion path without waiting for a real provider deadline.
    const partial = query.toLowerCase() === "search partial";
    const bound = (value: unknown) => value === "" || value == null ? null : Number(value);
    const minPrice = bound(req.body.minPrice), maxPrice = bound(req.body.maxPrice);
    const hasBudget = minPrice !== null || maxPrice !== null;
    const within = (row: SearchListing) => !hasBudget || row.total !== null && (minPrice === null || row.total >= minPrice) && (maxPrice === null || row.total <= maxPrice);
    const offers = empty ? [] : [1, 2, 3].map(id => fixtureListing(id, query, true)).filter(within);
    if (req.body.grader && req.body.grader !== "raw") for (const offer of offers) {
        offer.title = `TEST FIXTURE · ${query} ${req.body.grader} ${req.body.grade}`;
        offer.condition = "Graded";
    }
    const verified: SearchListing[] = partial ? [{ ...fixtureListing(1, query, true), match: "verified" as const, reasons: [] }].filter(within) : [];
    const searchId = randomUUID();
    searches.set(searchId, { criteria: { ...req.body }, reports: new Map() });
    if (searches.size > 20) searches.delete(searches.keys().next().value!);
    const result: CardSearchResponse = {
        searchId, query: `TEST FIXTURE: ${query}`, checkedAt, mode: req.body.number && req.body.set ? "comparison" : "discovery",
        shippingDestination: "12345", totalFound: empty ? 0 : partial ? 450 : 4, searched: empty ? 0 : partial ? 400 : 4,
        detailChecks: empty ? 0 : partial ? 1 : 3, detailAttempts: empty ? 0 : partial ? 4 : 3, searchesCompleted: 2, searchesAttempted: 2,
        timings: { summariesMs: 180, detailsMs: partial ? 60_000 : 520, totalMs: partial ? 60_180 : 700 }, excluded: 0, verified,
        candidates: empty || partial ? [] : [...offers, ...[fixtureListing(4, query)].filter(within)], best: null,
        ...(partial && { mode: "comparison" as const, partialReason: "detail-time-limit" as const }),
        ...(hasBudget && { priceRange: { minPrice, maxPrice } }),
        notice: "TEST FIXTURE ONLY. These invented prices exercise the interface. No real eBay listings were queried. Do not follow the placeholder listing links.",
    };
    result.identityCandidateIds = [...result.verified, ...result.candidates].filter(row => row.detailStatus === "refreshed").map(row => row.id);
    searches.get(searchId)!.data = result;
    if (!res.destroyed) res.json(result);
});
app.post(["/api/card-search/graded", "/api/card-search/graded/inventory"], async (req, res) => {
    const searchId = req.body.searchId;
    const saved = searches.get(searchId);
    if (!saved?.data) return res.status(404).json({ error: "TEST FIXTURE: run a search first." });
    const { data, criteria } = saved;
    if (req.path.endsWith("/inventory")) return res.json({ data, criteria });
    const controller = new AbortController();
    res.once("close", () => controller.abort());
    const post = async (route: string, fields: object) => {
        const response = await fetch(`http://127.0.0.1:${port}/api/card-search/${route}`, {
            method: "POST", headers: { "Content-Type": "application/json" }, signal: controller.signal,
            body: JSON.stringify({ searchId, criteria, ...fields }),
        });
        if (!response.ok) throw new Error("Fixture unavailable.");
        return response.json();
    };
    res.type("application/x-ndjson");
    const send = (event: object) => { if (!res.destroyed) res.write(JSON.stringify(event) + "\n"); };
    try {
        const outcome = await runGradedSelection(data, criteria, {
            now: Date.now, quote: row => post("details", { listingId: row.id, quoteOnly: true }),
            review: row => post("review", { listingId: row.id, mode: "initial" }),
            refresh: row => post("refresh", { listingId: row.id }),
            compare: (_criteria, listingIds) => post("deals", { listingIds }),
        }, send, controller.signal);
        send({ type: "complete", outcome });
    } catch { send({ type: "error", message: "TEST FIXTURE: comparison interrupted." }); }
    res.end();
});
app.use("/api", (_req, res) => res.status(404).json({ error: "TEST FIXTURE: endpoint not implemented." }));
app.get("/", async (_req, res) => {
    const html = await readFile(path.join(dist, "index.html"), "utf8");
    res.type("html").send(html.replace("<body>", '<body><div style="padding:12px;background:#fcdf70;color:#171717;text-align:center;font:700 14px system-ui">OFFLINE TEST FIXTURES · no real listings or purchases</div>'));
});
app.get("/favorites/catalog.json", (_req, res) => res.json(catalog));
app.use(express.static(dist));
const port = Number(process.env.POKESCOUT_PREVIEW_PORT || 3020);
app.listen(port, "127.0.0.1", () => console.log(`Offline TEST FIXTURE preview: http://localhost:${port}/ (Blastoise / Mewtwo / Image fail / Error / Empty / Slow / Search partial scenarios)`));
