import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import type { FoilPrinting } from "../../server/flips/match.ts";
import { clearStampArea } from "../search/printing-fixture.ts";

const { createListingReviewer } = await import("../../server/search/listing-review.ts");
const { passesPhotoChecks } = await import("../../server/search/deal-evaluation.ts");
const { AiSpendingError } = await import("../../server/ai/spending.ts");
const { checkPhotos } = await import("../../server/flips/photos.ts");
const { numberCloseUps, printedNumber } = await import("../../server/flips/number.ts");

// A made-up copy, read by Find's real rules from start to finish. Only the AI's answers and eBay are stand-ins.
const listing: ListingDetails = { id: "v1|120000000009|0", title: "Pikachu RC7/RC25 Generations Radiant Collection", url: "https://www.ebay.com/itm/120000000009",
    images: [1, 2, 3].map(index => `https://i.ebayimg.com/images/g/foil${index}/s-l1600.jpg`), price: 25, shipping: 4, shippingDestination: null,
    buyingOption: "FIXED_PRICE", bids: 0, endTime: null, seller: { username: "fixture", feedbackPercentage: 99.9, feedbackScore: 100 },
    condition: "Ungraded", cardCondition: null, conditionNotes: [], availability: "ACTIVE", aspects: { "Card Name": "Pikachu", "Card Number": "RC7/RC25", Set: "Generations" } };
const PRINTING: FoilPrinting = { catalogId: "pkmnprices-7", cardId: 7, name: "Pikachu", number: "RC7/RC25", set: "Generations: Radiant Collection", finish: "holo", edition: null, variant: "Holofoil", image: null };

/** Whether a copy whose photos show `foil` passes, when eBay's search result had `searchShipping`. */
async function passes(foil: string, { onlyFoil = true, searchShipping = 4 as number | null, number = "RC7/RC25", printed = "RC7/RC25" as string | null, strong = "same" as "same" | "creased" | "ungraded" | Error, first = {} as object, strongLooks = [] as string[] } = {}) {
    const photo = (field: string, value: string, evidence: string) => ({ field, value, source: "photo", photoIndex: 1, evidence });
    const identity = { observations: [photo("name", "Pikachu", "Printed name Pikachu."), photo("number", number, `Printed number ${number}.`), photo("language", "English", "Attack text reads Thunder Shock."),
        photo("finish", foil, `The card front shows a ${foil} finish.`), { field: "set", value: "Generations", source: "title", photoIndex: null, evidence: "Generations" }],
        issues: [], unreadableFields: ["edition", "year", "grader", "grade"], printingAssessment: clearStampArea() };
    const conditionAssessment = { condition: "lightly-played", grade: 6, cgcGrade: 6.5, confidence: "medium", summary: "Light edge wear.", coverage: { front: true, back: true, surface: true }, findings: [
        { area: "front", detail: "Front is clear and intact.", photoIndices: [1], severity: "none-visible" }, { area: "back", detail: "Back is clear and intact.", photoIndices: [2], severity: "none-visible" },
        { area: "edges", detail: "Slight whitening on the back edges.", photoIndices: [2], severity: "minor" },
        { area: "corners", detail: "Light corner wear.", photoIndices: [2], severity: "minor" }, { area: "surface", detail: "Angled view shows no major surface damage.", photoIndices: [3], severity: "none-visible" }], ...first };
    const review = createListingReviewer({ ready: async () => {}, details: async () => ({ ...listing, shipping: searchShipping }), images: async urls => urls.map(url => ({ url, dataUrl: "fixture" })) as never,
        save: async (_search, _criteria, result) => result, receipt: async () => null, saveReceipt: async () => {}, readSaved: async () => null as never,
        read: async request => request.schemaName === "listing_full_assessment_v2" ? { identityReading: identity, conditionAssessment, identityConcerns: [] } : identity });
    const result = await checkPhotos({ ...PRINTING, ...(onlyFoil && { onlyFoil }) }, { kind: "raw" }, listing.id, "b23e726a-0323-442a-bd36-e57d5bed6015", undefined,
        { review, details: async () => listing, passes: passesPhotoChecks, number: async url => { assert.match(url, /foil1/, "the photo the number was read from"); return printed; },
            strong: async checked => {
                strongLooks.push(checked.listingId);
                if (strong instanceof Error) throw strong;
                const crease = { area: "corners" as const, detail: "A short crease starts at the top edge above the evolution box.", photoIndices: [1], severity: "major" as const };
                return strong === "ungraded" ? { photos: [1, 2], status: "retake" } : { photos: [1, 2], status: "graded", assessment: { ...conditionAssessment, coverage: { front: true, back: true, surface: true },
                    findings: strong === "creased" ? [...conditionAssessment.findings.slice(0, 4), crease] : conditionAssessment.findings.slice(0, 4) } as never };
            } });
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

test("a copy whose number reads differently without the seller's title, or can't be read, doesn't pass", async () => {
    // As with a non-holo 22/82 sold as the holo 5/82: the first look repeated the title's number.
    for (const printed of ["RC22/RC25", "RC7/149", "RC7", null]) assert.equal(await passes("holo", { printed }), null, String(printed));
});

test("the second look sees only the photo and its lower corners, and nothing of what the seller or the search says", async () => {
    const photo = await sharp({ create: { width: 600, height: 800, channels: 3, background: "white" } }).composite([{ input: { create: { width: 100, height: 100, channels: 3, background: "red" } }, left: 500, top: 700 }]).jpeg().toBuffer();
    const red = await Promise.all((await numberCloseUps(photo)).map(async image => (await sharp(image).stats()).channels[1]!.min < 60));
    assert.deepEqual(red, [false, true]);
    const look = (number: unknown) => printedNumber(listing.images[0]!, undefined, { images: async () => [{ url: "", dataUrl: `data:image/jpeg;base64,${photo.toString("base64")}` }] as never,
        read: async request => { assert.equal(request.images.length, 3); assert.doesNotMatch(request.instructions + request.prompt, /RC7|Pikachu|Generations/); return { number }; } });
    assert.deepEqual([await look("22/82"), await look(null), await look("can't tell"), await look(5)], ["22/82", null, null, null]);
});

test("a crease only the stronger look finds makes the copy Damaged, and a copy it can't grade keeps the first look's condition", async () => {
    // As with a Blastoise 2/102: the first look took the crease at its top left corner for glare, three times.
    for (const searchShipping of [4, null]) assert.deepEqual(await passes("holo", { strong: "creased", searchShipping }), ["DMG", 2500, 400], String(searchShipping));
    assert.deepEqual(await passes("holo", { strong: "ungraded" }), ["LP", 2500, 400]);
    assert.deepEqual(await passes("holo", { strong: new Error("The photos didn't load.") }), ["LP", 2500, 400]);
    await assert.rejects(passes("holo", { strong: new AiSpendingError("AI_BUDGET", "The search's AI limit is reached.") }), AiSpendingError);
});

test("the stronger look is paid for only when a copy passed everything else and could still turn out worse", async () => {
    const looks: string[] = [];
    await passes("holo", { strongLooks: looks });
    assert.equal(looks.length, 1);
    await passes("holo", { printed: "RC22/RC25", strongLooks: looks });
    const damaged = await passes("holo", { strongLooks: looks, first: { condition: "damaged", grade: 3, cgcGrade: 3, summary: "A crease crosses the corner.",
        findings: [{ area: "front", detail: "Front is clear.", photoIndices: [1], severity: "none-visible" }, { area: "back", detail: "Back is clear and intact.", photoIndices: [2], severity: "none-visible" },
            { area: "corners", detail: "A crease crosses the top left corner.", photoIndices: [1], severity: "major" }, { area: "surface", detail: "Light wear.", photoIndices: [3], severity: "minor" }] } });
    assert.deepEqual([damaged?.[0], looks.length], ["DMG", 1]);
});

test("a Base Set copy sold as Unlimited is checked again as the Shadowless card its photos show", async () => {
    const seen = (feature: string, value: string, evidence: string) => ({ feature, value, photoIndices: [1], evidence });
    const base = { ...PRINTING, name: "Blastoise", number: "2/102", set: "Base Set", edition: null } as FoilPrinting;
    const twin = { guide: { HP: 250 }, printing: { ...base, catalogId: "pkmnprices-19079", cardId: 19079, set: "Base Set (Shadowless)", edition: "shadowless" as const } };
    const check = async ({ shadow = "absent", years = "Copyright reads 1995, 96, 98, 99 Nintendo.", known = true } = {}) => {
        const editions: (string | undefined)[] = [];
        const found = await checkPhotos(base, { kind: "raw" }, listing.id, "b23e726a-0323-442a-bd36-e57d5bed6015", undefined, {
            review: async ({ criteria }) => {
                editions.push(criteria.edition);
                const fits = criteria.edition === "shadowless";
                return { listingId: listing.id, verdict: fits ? "likely-match" : "unclear", observations: [{ field: "number", value: "2/102", source: "photo", photoIndex: 1, evidence: "" }], photos: [{ index: 1, url: listing.images[0]! }],
                    conditionAssessment: { condition: "heavily-played", grade: 4 }, eligibleForComparison: fits,
                    printingAssessment: { release: "original-base-set", edition: "shadowless", confidence: "medium", observations: [seen("edition-stamp", "absent", "No stamp."), seen("artwork-shadow", shadow, "The frame edge."), seen("copyright-line", "present", years)] } } as never;
            },
            details: async () => listing, passes: (_listing, review) => Boolean(review?.eligibleForComparison), number: async () => "2/102",
            strong: async () => ({ photos: [1, 2], status: "ungradable" }), ...(known && { shadowless: async () => twin }) });
        return { found, editions };
    };
    const shadowless = await check();
    assert.deepEqual([shadowless.found?.printing, shadowless.found?.condition, shadowless.editions], [twin, "HP", ["unlimited", "shadowless", "shadowless"]]);
    // With a shadow, with Unlimited's years, or with no such card in the catalog, it stays the card it was.
    assert.equal((await check({ shadow: "present" })).found, null);
    assert.equal((await check({ years: "Copyright reads 1995, 96, 98 Nintendo." })).found, null);
    assert.deepEqual((await check({ known: false })).editions, ["unlimited", "unlimited"]);
});
