// Offline visual QA only. No providers, credentials, storage or scheduler are imported.
// Build the client first; run: node --import tsx test/manual/card-search-preview.ts
import express from "express";
import path from "node:path";
import { readFile } from "node:fs/promises";
import type { CardSearchResponse, SearchListing } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";

const app = express();
const dist = path.resolve(import.meta.dirname, "../../client/dist");
app.use(express.json({ limit: "4kb" }));
app.use("/api", (_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
app.get("/api/shipping-destination", (_req, res) => res.json({ zip: "12345" }));
app.post("/api/card-search/review", async (req, res) => {
    const name = String(req.body.criteria?.name ?? "");
    if (/review error/i.test(name)) return res.status(503).json({ error: "TEST FIXTURE: AI photo review is unavailable. The listing and price are unchanged." });
    if (/review slow/i.test(name) || name === "Mewtwo") await new Promise(resolve => setTimeout(resolve, 5_000));
    const conflict = /review conflict/i.test(name);
    const unclear = /review unclear/i.test(name);
    const conditionUnknown = /review condition/i.test(name);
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
        warnings: ["TEST FIXTURE: photos cannot establish authenticity or the condition of the actual copy.", "TEST FIXTURE: seller metadata warnings remain unchanged."],
        photos: [{ index: 1, url: "https://i.ebayimg.com/images/g/TEST-FIXTURE/s-l1600.jpg" }],
        limitations: "AI identity assistance only. This does not authenticate the card or confirm its condition.",
        eligibleForComparison: !conflict && !unclear && !conditionUnknown,
        remainingQuestions: conflict ? ["The photo number conflicts with your card."] : unclear ? ["The card number is unreadable."] : conditionUnknown ? ["The seller has not confirmed the requested near-mint condition."] : [],
        resolvedQuestions: [{ field: "language", question: "English language is not confirmed in item specifics.", answer: "English", source: "photo", photoIndex: 1, evidence: "TEST FIXTURE: English attack text." }],
        refreshedTerms: { price: req.body.listingId === "test-fixture-1" ? 20 : 25, shipping: req.body.listingId === "test-fixture-1" ? 2 : 0, total: req.body.listingId === "test-fixture-1" ? 22 : 25,
            shippingDestination: "12345", checkedAt: new Date().toISOString(), availability: "ACTIVE" },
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
    const listing = (id: number, price: number, shipping: number | null): SearchListing => ({
        id: `test-fixture-${id}`,
        title: `TEST FIXTURE ${id} — ${query} · offline layout test, not an offer`,
        url: "https://www.ebay.com/itm/000000000000",
        image: "https://i.ebayimg.com/images/g/TEST-FIXTURE/s-l1600.jpg", price, shipping, total: shipping === null ? null : price + shipping,
        condition: "TEST FIXTURE — seller-stated near mint",
        seller: { username: "TEST-FIXTURE-SELLER", feedbackPercentage: 99.8, feedbackScore: 100 },
        checkedAt, match: shipping === null ? "candidate" : "verified",
        reasons: shipping === null ? ["TEST FIXTURE: shipping is unknown and cannot rank as free."] : [],
    });
    const empty = query.toLowerCase() === "empty";
    // Enter Search partial with number/set/finish to exercise the exact-search
    // completion path without waiting for a real provider deadline.
    const partial = query.toLowerCase() === "search partial";
    const bound = (value: unknown) => value === "" || value == null ? null : Number(value);
    const minPrice = bound(req.body.minPrice), maxPrice = bound(req.body.maxPrice);
    const hasBudget = minPrice !== null || maxPrice !== null;
    const within = (row: SearchListing) => !hasBudget || row.total !== null && (minPrice === null || row.total >= minPrice) && (maxPrice === null || row.total <= maxPrice);
    const offers = empty ? [] : [listing(1, 20, 2), listing(2, 25, 0)].map(item => ({ ...item, match: "candidate" as const, reasons: ["English language is not confirmed in item specifics."] })).filter(within);
    const verified: SearchListing[] = partial ? [listing(1, 20, 2)].filter(within) : [];
    const result: CardSearchResponse = {
        searchId: "offline-test-fixture", query: `TEST FIXTURE: ${query}`, checkedAt,
        shippingDestination: "12345", totalFound: empty ? 0 : partial ? 450 : 3, searched: empty ? 0 : partial ? 50 : 3,
        detailChecks: empty ? 0 : partial ? 1 : 3, excluded: 0, verified,
        candidates: empty || partial ? [] : [...offers, ...[listing(3, 10, null)].filter(within)], best: null,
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
