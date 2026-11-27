// Offline visual QA only. No providers, credentials, storage or scheduler are imported.
// Build the client first; run: node --import tsx test/manual/card-search-preview.ts
import express from "express";
import path from "node:path";
import { readFile } from "node:fs/promises";
import type { CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ConditionAssessment, ListingOfferRefresh, ListingReview } from "../../shared/listing-review.ts";

// Public photos previously observed in the local acceptance check. They are
// illustration-only: all identities, condition estimates and prices below are
// invented TEST FIXTURES, never a valuation of these pictured cards.
const publicPhotos = [
    "https://i.ebayimg.com/images/g/FacAAeSwQXxq-8Ir/s-l1600.jpg",
    "https://i.ebayimg.com/images/g/N78AAeSwKpJq-8Ir/s-l1600.jpg",
    "https://i.ebayimg.com/images/g/e4gAAeSwziRq-8Ir/s-l1600.jpg",
];
const failedPhoto = "https://unavailable-offline-fixture.ebayimg.com/photo.jpg";
const fingerprint = (id: string) => `offline-test-photos-v2:${id}`;
const fixtureSpecs = [
    { price: 20, shipping: 2, condition: "lightly-played", grade: 6, label: "cheaper copy" },
    { price: 29, shipping: 0, condition: "near-mint", grade: 8, label: "cleaner copy" },
    { price: 48, shipping: 0, condition: "mint", grade: 9, label: "highest photo grade" },
    { price: 10, shipping: null, condition: "moderately-played", grade: 4, label: "unquoted shipping" },
] satisfies { price: number; shipping: number | null; condition: ConditionAssessment["condition"]; grade: number; label: string }[];
const fixtureIndex = (id: string) => Math.max(0, Math.min(fixtureSpecs.length - 1, Number(id.split("-").at(-1)) - 1 || 0));
function fixtureListing(id: number, query: string, full = false): SearchListing {
    const spec = fixtureSpecs[id - 1] ?? fixtureSpecs[0];
    const checkedAt = new Date().toISOString();
    const images = full ? [...publicPhotos, failedPhoto] : publicPhotos.slice(0, 1);
    return { id: `test-fixture-${id}`, title: `TEST FIXTURE ${id} - ${query} - ${spec.label}; not an offer`,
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
app.use(express.json({ limit: "4kb" }));
app.use("/api", (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
app.get("/api/shipping-destination", (_req, res) => res.json({ zip: "12345" }));
app.post("/api/card-search/details", async (req, res) => {
    const name = String(req.body.criteria?.name ?? "Mewtwo");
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
    if (/review error/i.test(name)) return res.status(503).json({ error: "TEST FIXTURE: AI photo review is unavailable. The listing and price are unchanged." });
    if (/review slow/i.test(name) || name === "Mewtwo") await new Promise(resolve => setTimeout(resolve, 5_000));
    const conflict = /review conflict/i.test(name);
    const unclear = /review unclear/i.test(name);
    const conditionUnknown = /review condition/i.test(name);
    const deep = req.body.mode === "deep";
    if (deep && !/review slow/i.test(name) && name !== "Mewtwo") await new Promise(resolve => setTimeout(resolve, 2_000));
    const spec = fixtureSpecs[fixtureIndex(String(req.body.listingId))];
    const inspected = deep ? publicPhotos : publicPhotos.slice(0, 6);
    const requestedCondition = String(req.body.criteria?.condition ?? "any");
    const conditionMismatch = requestedCondition === "near-mint" && spec.grade < 7;
    const review: ListingReview = {
        listingId: req.body.listingId, checkedAt: new Date().toISOString(),
        verdict: conflict ? "conflicting-evidence" : unclear ? "unclear" : "likely-match",
        summary: `TEST FIXTURE: ${conflict ? "The photo number conflicts with the requested card." : unclear ? "The collector number is too blurry to read." : "The title and readable card details support the selected printing."} Reviewed the submitted search for ${name}.`,
        observations: [
            { field: "name", value: name, source: "photo", photoIndex: 1, evidence: "TEST FIXTURE: readable name at the top of the card.", relation: "supports" },
            { field: "number", value: conflict ? "99/999" : String(req.body.criteria?.number || "10/102"), source: "photo", photoIndex: 1, evidence: "TEST FIXTURE: number printed at the lower right.", relation: conflict ? "conflicts" : "supports" },
            { field: "number", value: String(req.body.criteria?.number || "10/102"), source: "title", photoIndex: null, evidence: "TEST FIXTURE: the same collector number is also in the title.", relation: "supports" },
            { field: "language", value: "English", source: "photo", photoIndex: 1, evidence: "TEST FIXTURE: readable English attack text.", relation: "supports" },
            { field: "edition", value: String(req.body.criteria?.edition || "unlimited"), source: "title", photoIndex: null, evidence: "TEST FIXTURE: edition is stated in the title, not established from the photo.", relation: "supports" },
        ],
        warnings: [], photos: inspected.map((url, index) => ({ index: index + 1, url })),
        limitations: "TEST FIXTURE: all condition estimates are invented for UI testing.",
        mode: deep ? "deep" : "initial", reviewStatus: conditionUnknown ? "insufficient-evidence" : "complete",
        availablePhotoCount: publicPhotos.length + 1, sourceFingerprint: fingerprint(String(req.body.listingId)),
        conditionAssessment: { condition: conditionUnknown ? null : spec.condition, grade: conditionUnknown ? null : spec.grade,
            summary: `TEST FIXTURE: ${conditionUnknown ? "The available photo detail is insufficient for a condition estimate." : deep ? "Expanded photo inspection retained the estimate and added edge and surface findings." : "A representative photo inspection supports this illustrative condition estimate."}`,
            confidence: conditionUnknown ? "low" : "medium", coverage: { front: true, back: !conditionUnknown, surface: !conditionUnknown },
            findings: [{ area: "corners", detail: `TEST FIXTURE: ${spec.grade < 7 ? "Visible corner wear." : "Little visible corner wear."}`, photoIndices: [1], severity: spec.grade < 7 ? "moderate" : "minor" },
                ...(deep ? [{ area: "surface" as const, detail: "TEST FIXTURE: the expanded inspection found no additional visible surface defect.", photoIndices: [3], severity: "none-visible" as const }] : [])] },
        eligibleForComparison: !conflict && !unclear && !conditionUnknown && !conditionMismatch && spec.shipping !== null,
        remainingQuestions: conflict ? ["The photo number conflicts with your card."] : unclear ? ["The card number is unreadable."] : conditionUnknown ? ["The seller has not confirmed the requested near-mint condition."] : conditionMismatch ? ["TEST FIXTURE: visible wear does not meet the selected near-mint condition."] : spec.shipping === null ? ["Shipping cost needs confirmation."] : [],
        resolvedQuestions: [{ field: "language", question: "English language is not confirmed in item specifics.", answer: "English", source: "photo", photoIndex: 1, evidence: "TEST FIXTURE: English attack text." }],
        refreshedTerms: fixtureTerms(String(req.body.listingId)),
    };
    if (!res.destroyed) res.json(review);
});
app.post("/api/card-search/interpret", async (req, res) => {
    const input = String(req.body?.input ?? "");
    if (input === "AI error") return res.status(503).json({ error: "TEST FIXTURE: AI unavailable. Enter the card fields manually." });
    if (input.startsWith("Slow AI")) await new Promise(resolve => setTimeout(resolve, 5_000));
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
    const verified: SearchListing[] = partial ? [{ ...fixtureListing(1, query, true), match: "verified" as const, reasons: [] }].filter(within) : [];
    const result: CardSearchResponse = {
        searchId: "offline-test-fixture", query: `TEST FIXTURE: ${query}`, checkedAt, mode: req.body.number && req.body.set ? "comparison" : "discovery",
        shippingDestination: "12345", totalFound: empty ? 0 : partial ? 450 : 4, searched: empty ? 0 : partial ? 400 : 4,
        detailChecks: empty ? 0 : partial ? 1 : 3, detailAttempts: empty ? 0 : partial ? 4 : 3, searchesCompleted: 2, searchesAttempted: 2,
        timings: { summariesMs: 180, detailsMs: partial ? 60_000 : 520, totalMs: partial ? 60_180 : 700 }, excluded: 0, verified,
        candidates: empty || partial ? [] : [...offers, ...[fixtureListing(4, query)].filter(within)], best: null,
        ...(partial && { mode: "comparison" as const, partialReason: "detail-time-limit" as const }),
        ...(hasBudget && { priceRange: { minPrice, maxPrice } }),
        notice: "TEST FIXTURE ONLY. These invented prices exercise the interface. No real eBay listings were queried. Do not follow the placeholder listing links.",
    };
    if (!res.destroyed) res.json(result);
});
app.use("/api", (_req, res) => res.status(404).json({ error: "TEST FIXTURE: endpoint not implemented." }));
app.get("/", async (_req, res) => {
    const html = await readFile(path.join(dist, "index.html"), "utf8");
    res.type("html").send(html.replace("<body>", '<body><div style="padding:12px;background:#fcdf70;color:#171717;text-align:center;font:700 14px system-ui">OFFLINE TEST FIXTURES · no real listings or purchases</div>'));
});
app.use(express.static(dist));
app.listen(3020, "127.0.0.1", () => console.log("Offline TEST FIXTURE preview: http://localhost:3020/ (Error / Empty / Slow / Search partial query scenarios)"));
