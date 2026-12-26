import test from "node:test";
import assert from "node:assert/strict";
import { prioritizeRawListings } from "../../server/search/deal-workflow.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import { parseCardSearch, searchListingFromDetails } from "../../server/search/card-search.ts";
import { findingsCeiling, validateConditionAssessment } from "../../server/search/listing-condition.ts";
import { sellerDamageWarning, sellerWarningText } from "../../shared/condition-wording.ts";
import { catalogPhotosForEdition } from "../../shared/catalog-photo.ts";
import type { SearchListing } from "../../shared/card-search.ts";

// Sanitized discovery cases. No seller data, network, credentials or paid models.
// Item, shipping, delivered total from the three live quotes for each printing.
const cards = [
    ["Chansey 3/102 Base Set", [7.99, 0, 7.99], [10, 0, 10], [11.99, 0, 11.99]],
    ["Clefairy 5/102 Base Set", [6.99, 0, 6.99], [10, 1, 11], [16.03, 0, 16.03]],
    ["Hitmonchan 7/102 Base Set", [4.75, 0, 4.75], [5.99, 0, 5.99], [7.99, 0, 7.99]],
    ["Moltres 12/62 Fossil", [14.49, 0, 14.49], [17.15, 0, 17.15], [19.97, 0, 19.97]],
    ["Magneton 9/102 Base Set", [6.9, 0, 6.9], [6.37, 0.78, 7.15], [8, 1.25, 9.25]],
    ["Nidoking 11/102 Base Set", [9.99, 0.78, 10.77], [9.99, 1.99, 11.98], [14.99, 0.99, 15.98]],
    ["Zapdos 16/102 Base Set", [9, 0, 9], [11.95, 0, 11.95], [14.99, 0, 14.99]],
    ["Clefable 1/64 Jungle", [8.99, 0, 8.99], [9.99, 0, 9.99], [14.99, 1.36, 16.35]],
    ["Electrode 2/64 Jungle", [1, 1.5, 2.5], [6, 1.5, 7.5], [8.98, 1.25, 10.23]],
    ["Flareon 3/64 Jungle", [33.99, 0, 33.99], [35.5, 4.99, 40.49], [34.99, 6.5, 41.49]],
    ["Jolteon 4/64 Jungle", [19.99, 4.99, 24.98], [19.99, 7, 26.99], [39.99, 0, 39.99]],
    ["Kangaskhan 5/64 Jungle", [4.61, 0, 4.61], [4.99, 0, 4.99], [6.49, 0, 6.49]],
    ["Mr. Mime 6/64 Jungle", [9, 1.5, 10.5], [15, 0, 15], [12, 3, 15]],
    ["Nidoqueen 7/64 Jungle", [10.68, 0, 10.68], [10, 1.32, 11.32], [16.49, 0, 16.49]],
    ["Pidgeot 8/64 Jungle", [10, 0, 10], [10, 1.3, 11.3], [19.99, 0, 19.99]],
    ["Pinsir 9/64 Jungle", [5.69, 1.5, 7.19], [13, 0, 13], [12.98, 1.62, 14.6]],
    ["Scyther 10/64 Jungle", [6.95, 0, 6.95], [6.49, 1.35, 7.84], [18, 0, 18]],
    ["Snorlax 11/64 Jungle", [25.42, 12.77, 38.19], [40, 1.5, 41.5], [44.99, 0, 44.99]],
    ["Venomoth 13/64 Jungle", [9.62, 0, 9.62], [12, 0, 12], [14.25, 0, 14.25]],
    ["Victreebel 14/64 Jungle", [12.84, 0, 12.84], [13.99, 0, 13.99], [18, 0, 18]],
    ["Vileplume 15/64 Jungle", [8.99, 1, 9.99], [9.99, 0, 9.99], [15, 0, 15]],
    ["Wigglytuff 16/64 Jungle", [10.49, 0, 10.49], [13.99, 0, 13.99], [15.99, 0, 15.99]],
    ["Aerodactyl 1/62 Fossil", [9, 0, 9], [9.99, 0.78, 10.77], [15, 0, 15]],
    ["Articuno 2/62 Fossil", [3, 1.5, 4.5], [14.96, 1.5, 16.46], [19.99, 0, 19.99]],
    ["Ditto 3/62 Fossil", [1.2, 1.5, 2.7], [10, 0, 10], [10, 6, 16]],
    ["Dragonite 4/62 Fossil", [10, 0, 10], [10, 1.36, 11.36], [60, 5, 65]],
    ["Haunter 6/62 Fossil", [1.79, 0.99, 2.78], [12.99, 0, 12.99], [14, 1.36, 15.36]],
    ["Hitmonlee 7/62 Fossil", [7.99, 2, 9.99], [11.32, 1.36, 12.68], [16.99, 0, 16.99]],
    ["Hypno 8/62 Fossil", [9, 0, 9], [9.49, 0, 9.49], [10.99, 0, 10.99]],
    ["Kabutops 9/62 Fossil", [10, 1.5, 11.5], [11.56, 0, 11.56], [13, 2, 15]],
    ["Dark Alakazam 1/82 Team Rocket", [24, 6.13, 30.13], [24.25, 13.79, 38.04], [60, 0.79, 60.79]],
    ["Dark Arbok 2/82 Team Rocket", [5, 1.36, 6.36], [9.45, 0.99, 10.44], [12, 0, 12]],
    ["Dark Dragonite 5/82 Team Rocket", [110, 0, 110], [110.92, 14.05, 124.97], [119.95, 6.99, 126.94]],
    ["Dark Dugtrio 6/82 Team Rocket", [29.99, 1.5, 31.49], [34.99, 0, 34.99], [49.99, 5.99, 55.98]],
    ["Dark Golbat 7/82 Team Rocket", [15, 1.36, 16.36], [23.8, 0, 23.8], [34.99, 4.99, 39.98]],
    ["Dark Gyarados 8/82 Team Rocket", [35.99, 8, 43.99], [29.95, 5.95, 35.9], [48.27, 0.78, 49.05]],
    ["Dark Hypno 9/82 Team Rocket", [18, 1.36, 19.36], [10, 6.03, 16.03], [36.27, 4.99, 41.26]],
    ["Dark Machamp 10/82 Team Rocket", [50.43, 0, 50.43], [45.99, 0, 45.99], [32.99, 6.03, 39.02]],
    ["Dark Slowbro 12/82 Team Rocket", [34.99, 0, 34.99], [35.99, 0, 35.99], [29.99, 0, 29.99]],
    ["Dark Weezing 14/82 Team Rocket", [7, 0, 7], [4.99, 0, 4.99], [6.99, 0, 6.99]],
    ["Azumarill 2/111 Neo Genesis", [17.99, 0, 17.99], [11, 1.3, 12.3], [12, 6.13, 18.13]],
    ["Bellossom 3/111 Neo Genesis", [25, 1.49, 26.49], [19.5, 6.03, 25.53], [11, 1.36, 12.36]],
    ["Heracross 6/111 Neo Genesis", [35, 3.99, 38.99], [19, 1.36, 20.36], [31, 6, 37]],
    ["Jumpluff 7/111 Neo Genesis", [9.99, 0, 9.99], [7.99, 0, 7.99], [8, 0, 8]],
    ["Kingdra 8/111 Neo Genesis", [10.11, 2, 12.11], [7.57, 1.36, 8.93], [4.99, 1.36, 6.35]],
    ["Meganium 10/111 Neo Genesis", [69.99, 4.99, 74.98], [69.99, 10, 79.99], [40.54, 5.49, 46.03]],
    ["Pichu 12/111 Neo Genesis", [65, 8.95, 73.95], [112, 5.47, 117.47], [63.86, 16.36, 80.22]],
    ["Skarmory 13/111 Neo Genesis", [16.99, 1.36, 18.35], [65.83, 15.24, 81.07], [22.5, 0, 22.5]],
    ["Slowking 14/111 Neo Genesis", [50, 0, 50], [71.53, 0, 71.53], [75, 6, 81]],
    ["Steelix 15/111 Neo Genesis", [21.24, 8.65, 29.89], [59.99, 0, 59.99], [28.99, 0, 28.99]],
] as const;
const details: ListingDetails = {
    id: "v1|120000000001|0", title: "Example", url: "https://www.ebay.com/itm/120000000001",
    images: ["https://i.ebayimg.com/images/g/fixture/s-l1600.jpg"], price: 0, shipping: 0, shippingDestination: null,
    buyingOption: "FIXED_PRICE", bids: 0, endTime: null, availability: "ACTIVE",
    seller: { username: "fixture", feedbackPercentage: 99.9, feedbackScore: 100 },
    condition: "Ungraded", cardCondition: null, conditionNotes: [], aspects: {}
};
test("recorded printings preserve delivered totals and never treat unknown shipping as free", () => {
    for (const [card, ...quotes] of cards) {
        const quote = (price: number, shipping: number | null) => searchListingFromDetails(
            { ...details, title: card, price, shipping }, "2026-12-19T22:00:00Z", []);
        for (const [price, shipping, total] of quotes) assert.equal(quote(price, shipping).total, total, card);
        assert.equal(quote(quotes[0][0], null).total, null, card);
    }
});
const row = (title: string, total: number) => ({ title, total } as SearchListing);
for (const [card] of cards) test("raw scheduling keeps mislabeled copies: " + card, () => {
    const [, name, number, set] = card.match(/^(.+?) (\d+\/\d+) (.+)$/)!;
    const criteria = parseCardSearch({ name, number, set, edition: "unlimited", grader: "raw" });
    const exact = [35.95, 19.99, 41, 49].map(price => row(name + " 0" + number + " Holo", price));
    const rest = ["Promo", "German", "1st Edition", "Italian", "French", "REVESE HOLO"].map(tag => row(card + " " + tag, 5));
    const ambiguous = row("Rare card", 1);
    const input = [...rest, ...exact, ambiguous];
    const order = prioritizeRawListings(input, criteria);
    assert.deepEqual(order.slice(0, 4), [exact[1], exact[0], exact[2], ambiguous]);
    assert.equal(order.length, input.length);
    assert.deepEqual(new Set(order), new Set(input));
});

test("blank and whitespace Pixel bounds place a missing quote by its item price without overriding zero", () => {
    const criteria = parseCardSearch({ name: "Moltres", number: "12/62", set: "Fossil", grader: "raw" });
    const low = row("Moltres 12/62", 15), high = row("Moltres 12/62", 21);
    const unknown = { ...low, total: null, shipping: null, price: 1 };
    for (const value of ["", "  ", null, undefined]) {
        const bounds = { ...criteria, minPrice: value, maxPrice: value } as unknown as typeof criteria;
        assert.deepEqual(prioritizeRawListings([unknown, high, low], bounds), [unknown, low, high]);
        assert.deepEqual(prioritizeRawListings([{ ...unknown, price: 16 }, high, low], bounds), [low, { ...unknown, price: 16 }, high]);
    }
    assert.deepEqual(prioritizeRawListings([unknown, high, low], { ...criteria, maxPrice: 0 }), [unknown, low, high]);
});

test("exact price: prioritize matches and missing quotes that could reach the price, without dropping stale offers", () => {
    const target = parseCardSearch({ name: "Raichu", set: "Base Set", number: "14/102", minPrice: 39.88, maxPrice: 39.88 });
    const tooCheap = row("Raichu 14/102", 19.99);
    const exact = { ...row("Raichu 14/102", 39.88), price: 34.88, shipping: 5 };
    const bargain = row("old foil", 39.88);
    const tooHigh = row("Raichu 14/102", 39.89);
    const unknown = { ...row("Raichu 14/102", 1), price: 30, shipping: null, total: null };
    const inventory = [tooCheap, tooHigh, bargain, unknown, exact];
    const scheduled = prioritizeRawListings(inventory, target);
    assert.deepEqual(scheduled, [unknown, exact, bargain, tooCheap, tooHigh]);
    assert.deepEqual(inventory, [tooCheap, tooHigh, bargain, unknown, exact]);
});

test("price bounds retain a mislabeled review slot inside the requested range", () => {
    const criteria = parseCardSearch({ name: "Ditto", set: "Fossil", number: "3/62", minPrice: 10, maxPrice: 20 });
    const match = (price: number) => row("Ditto 3/62", price);
    const misnamed = row("Vintage", 12);
    const scheduled = prioritizeRawListings([match(1), misnamed, match(16), match(19), match(10), match(20)], criteria);
    assert.deepEqual(scheduled.map(x => x.total), [10, 16, 19, 12, 20, 1]);
});

test("Raichu: moderate perimeter whitening plus slight centering cannot force a four", () => {
    assert.equal(findingsCeiling([
        { area: "edges", severity: "moderate", detail: "Bottom whitening", photoIndices: [2] },
        { area: "corners", severity: "moderate", detail: "Bottom whitening", photoIndices: [2] },
        { area: "surface", severity: "minor", detail: "Light marks", photoIndices: [1] },
        { area: "centering", severity: "minor", detail: "Slight imbalance", photoIndices: [1] }
    ]), 5);
});

test("Pixel Raichu: slight centering cannot compound an existing five-point wear ceiling", () => {
    // The $39.88 and $35.95 offers differed on corner wear. Both had
    // moderate edges and surface. Preserve a stricter original estimate.
    for (const corners of ["minor", "moderate"] as const) {
        const reading = {
            condition: "moderately-played", grade: 6, cgcGrade: 6.5, confidence: "medium",
            summary: "Visible edge whitening and surface marks.",
            coverage: { front: true, back: true, surface: true },
            findings: [
                { area: "front", severity: "minor", detail: "Front visible.", photoIndices: [1] },
                { area: "back", severity: "minor", detail: "Back visible.", photoIndices: [2] },
                { area: "corners", severity: corners, detail: "Lower corner wear.", photoIndices: [2] },
                { area: "edges", severity: "moderate", detail: "Lower edge whitening.", photoIndices: [2] },
                { area: "surface", severity: "moderate", detail: "Holo surface marks.", photoIndices: [1] },
                { area: "centering", severity: "minor", detail: "Minor imbalance.", photoIndices: [1] }
            ]
        };
        const limited = validateConditionAssessment(reading, 2);
        assert.deepEqual([limited.grade, limited.cgcGrade, limited.condition], [5, 5.5, "moderately-played"]);
        const stricter = validateConditionAssessment({ ...reading, grade: 4, cgcGrade: 4.5 }, 2);
        assert.deepEqual([stricter.grade, stricter.cgcGrade], [4, 4.5]);
    }
});

test("[critical:crease] Clefable crease and Haunter paper loss remain hard limits despite clean borders elsewhere", () => {
    assert.equal(findingsCeiling([{ area: "front", severity: "major", detail: "Vertical crease through the artwork.", photoIndices: [1, 7, 14] }]), 3);
    assert.equal(findingsCeiling([{ area: "corners", severity: "major", detail: "Visible paper loss at lower right.", photoIndices: [14] }]), 4);
});

test("seller damage warning is separate from HP stats and negative disclosures", () => {
    const title = "Dragonair Rare Base Set 018/102 HP";
    assert.equal(sellerWarningText(title, "Heavily played (Poor)"), "Seller’s condition is “Heavily played (Poor)”.");
    assert.equal(sellerWarningText(title, "Moderately played"), "Seller’s title says “HP” (heavily played).");
    assert.equal(sellerWarningText("Dragonair 80 HP", "Moderately played"), null);
    assert.equal(sellerWarningText("Dragonair Damaged", "Heavily played"), "Seller’s title says “Damaged”.");
    for (const label of ["DMG", "Damaged", "HP", "14/102 HP", "Heavily played (Poor)", "Heavy Play"])
        assert.ok(sellerDamageWarning("Raichu " + label, "Ungraded"));
    for (const title of ["Raichu 80 HP", "Raichu HP 80", "No damage", "Not damaged", "Damaged sleeve", "Holder damaged", "Not heavily played"])
        assert.equal(sellerDamageWarning(title, "Ungraded"), false);
});

test("verified Raichu scans are edition specific even with a padded catalog number", () => {
    const card = { name: "Raichu", set: "Base Set", number: "014/102" };
    assert.match(catalogPhotosForEdition(card, "unlimited")[0]!, /072b5132f453d89a/);
    assert.match(catalogPhotosForEdition(card, "first-edition")[0]!, /base1\/14/);
    assert.match(catalogPhotosForEdition(card, "shadowless")[0]!, /base1-14s/);
});

test("Dark Gyarados 8/82 gives Team Rocket priority over its same-number reprint and keeps both", () => {
    const original = row("Dark Gyarados 8/82 Team Rocket Holo", 16);
    const reprint = row("Dark Gyarados 8/82 Celebrations 25th Anniversary", 4);
    const criteria = parseCardSearch({ name: "Dark Gyarados", number: "8/82", set: "Team Rocket", grader: "raw" });
    assert.deepEqual(prioritizeRawListings([reprint, original], criteria), [original, reprint]);
    assert.deepEqual(prioritizeRawListings([original, reprint], { ...criteria, set: "Celebrations" }), [reprint, original]);
});
