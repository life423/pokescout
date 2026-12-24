import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import type { FoilPrinting } from "../../server/flips/match.ts";
import { clearStampArea } from "../search/printing-fixture.ts";

const { createListingReviewer } = await import("../../server/search/listing-review.ts");
const { passesPhotoChecks } = await import("../../server/search/deal-evaluation.ts");
const { checkPhotos } = await import("../../server/flips/photos.ts");

// A made-up copy, read by Find's real rules from start to finish. Only the AI's answers and eBay are stand-ins.
const listing: ListingDetails = { id: "v1|120000000009|0", title: "Pikachu RC7/RC25 Generations Radiant Collection", url: "https://www.ebay.com/itm/120000000009",
    images: [1, 2, 3].map(index => `https://i.ebayimg.com/images/g/foil${index}/s-l1600.jpg`), price: 25, shipping: 4, shippingDestination: null,
    buyingOption: "FIXED_PRICE", bids: 0, endTime: null, seller: { username: "fixture", feedbackPercentage: 99.9, feedbackScore: 100 },
    condition: "Ungraded", cardCondition: null, conditionNotes: [], availability: "ACTIVE", aspects: { "Card Name": "Pikachu", "Card Number": "RC7/RC25", Set: "Generations" } };
const PRINTING: FoilPrinting = { catalogId: "pkmnprices-7", cardId: 7, name: "Pikachu", number: "RC7/RC25", set: "Generations: Radiant Collection", finish: "holo", edition: null, variant: "Holofoil", image: null };

/** Whether a copy whose photos show `foil` passes, when eBay's search result had `searchShipping`. */
async function passes(foil: string, { onlyFoil = true, searchShipping = 4 as number | null, number = "RC7/RC25" } = {}) {
    const photo = (field: string, value: string, evidence: string) => ({ field, value, source: "photo", photoIndex: 1, evidence });
    const identity = { observations: [photo("name", "Pikachu", "Printed name Pikachu."), photo("number", number, `Printed number ${number}.`), photo("language", "English", "Attack text reads Thunder Shock."),
        photo("finish", foil, `The card front shows a ${foil} finish.`), { field: "set", value: "Generations", source: "title", photoIndex: null, evidence: "Generations" }],
        issues: [], unreadableFields: ["edition", "year", "grader", "grade"], printingAssessment: clearStampArea() };
    const conditionAssessment = { condition: "lightly-played", grade: 6, cgcGrade: 6.5, confidence: "medium", summary: "Light edge wear.", coverage: { front: true, back: true, surface: true }, findings: [
        { area: "front", detail: "Front is clear and intact.", photoIndices: [1], severity: "none-visible" }, { area: "back", detail: "Back is clear and intact.", photoIndices: [2], severity: "none-visible" },
        { area: "edges", detail: "Slight whitening on the back edges.", photoIndices: [2], severity: "minor" },
        { area: "corners", detail: "Light corner wear.", photoIndices: [2], severity: "minor" }, { area: "surface", detail: "Angled view shows no major surface damage.", photoIndices: [3], severity: "none-visible" }] };
    const review = createListingReviewer({ ready: async () => {}, details: async () => ({ ...listing, shipping: searchShipping }), images: async urls => urls.map(url => ({ url, dataUrl: "fixture" })) as never,
        save: async (_search, _criteria, result) => result, receipt: async () => null, saveReceipt: async () => {}, readSaved: async () => null as never,
        read: async request => request.schemaName === "listing_full_assessment_v2" ? { identityReading: identity, conditionAssessment, identityConcerns: [] } : identity });
    const result = await checkPhotos({ ...PRINTING, ...(onlyFoil && { onlyFoil }) }, { kind: "raw" }, listing.id, "b23e726a-0323-442a-bd36-e57d5bed6015", undefined,
        { review, details: async () => listing, passes: passesPhotoChecks });
    return result && [result.condition, result.itemCents, result.shippingCents];
}

test("a card with one foil finish passes whichever foil the photos show, with or without a delivery price in the search result", async () => {
    for (const foil of ["holo", "reverse-holo"]) for (const searchShipping of [4, null])
        assert.deepEqual(await passes(foil, { searchShipping }), ["LP", 2500, 400], `${foil}, ${searchShipping}`);
    assert.deepEqual(await passes("holo", { onlyFoil: false }), ["LP", 2500, 400]);
});

test("a copy without foil, of another foil the card comes in, or with another number doesn't pass", async () => {
    assert.equal(await passes("non-holo"), null);
    assert.equal(await passes("reverse-holo", { onlyFoil: false }), null);
    assert.equal(await passes("holo", { number: "RC8/RC25" }), null);
});
