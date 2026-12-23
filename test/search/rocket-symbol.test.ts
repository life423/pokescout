import assert from "node:assert/strict";
import test from "node:test";
import { reconcileListingReading } from "../../server/search/listing-review.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";

const at = "2026-12-23T06:25:00.000Z";
const details: any = { id: "v1|120000000018|0", title: "Dark Alakazam 18/82 Rare Team Rocket Unlimited MP", url: "https://www.ebay.com/itm/120000000018",
    images: ["https://i.ebayimg.com/images/g/rocket1/s-l1600.jpg"], price: 9, shipping: 0, shippingDestination: null, buyingOption: "FIXED_PRICE", bids: 0, endTime: null,
    seller: { username: "fixture", feedbackPercentage: 100, feedbackScore: 1000 }, condition: "Ungraded", cardCondition: null, conditionNotes: [], availability: "ACTIVE", aspects: {}, retrievedAt: at };
const criteria = parseCardSearch({ name: "Dark Alakazam", number: "18/82", set: "Team Rocket", finish: "non-holo", edition: "unlimited", condition: "any" });
const card: any = { id: "tcgdex:base5-18", catalogId: "base5-18", name: "Dark Alakazam", number: "18/82", set: "Team Rocket", source: "tcgdex", finishes: ["non-holo"],
    exclusiveFinish: "non-holo", sourceUrl: "https://api.tcgdex.net/v2/en/cards/base5-18" };
const photo = (field: string, value: string, evidence: string) => ({ field, value, source: "photo", photoIndex: 1, evidence });
const review = (symbol: string) => reconcileListingReading({ observations: [
    photo("name", "Dark Alakazam", "Printed name Dark Alakazam"), photo("number", "18/82", "Printed number 18/82"), photo("language", "English", "Attack text reads Mind Shock"),
    photo("edition", "unlimited", "No edition stamp visible"), photo("finish", "holo", "Holofoil visible in artwork"),
    { field: "set", value: "Team Rocket", source: "title", photoIndex: null, evidence: "Team Rocket" },
], issues: [], unreadableFields: ["year", "grader", "grade"], printingAssessment: { release: "other", edition: null, confidence: "high", observations: [
    ["anniversary-mark", "absent", "No Pikachu anniversary logo on front"], ["expansion-symbol", "present", symbol], ["copyright-line", "present", "1999-2000 Wizards"],
    ["edition-stamp", "absent", "No edition stamp below the artwork"], ["front-layout", "present", "Complete card front"], ["variant-stamp", "absent", "No extra stamp"],
].map(([feature, value, evidence]) => ({ feature, value, photoIndices: [1], evidence })) } } as any, details, criteria, [{ index: 1, url: details.images[0] }], at, null, undefined, [], card);

test("Team Rocket's R symbol lets the catalog's one finish correct a false holo reading", () => {
    for (const symbol of ["Team Rocket R symbol beside the text box", "Rocket R symbol beside text box", "Black R symbol below the art", "Rocket's R expansion symbol"])
        assert.equal(review(symbol).verdict, "likely-match", symbol);
    for (const symbol of ["Fossil symbol beside the text box", "Team Rocket Returns R symbol", "Not the Rocket R symbol", "Star rarity symbol", "A small symbol beside the number"])
        assert.equal(review(symbol).verdict, "conflicting-evidence", symbol);
});
