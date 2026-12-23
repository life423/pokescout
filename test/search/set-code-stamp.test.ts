import assert from "node:assert/strict";
import test from "node:test";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { reconcileListingReading, validateConditionReading } from "../../server/search/listing-review.ts";
import { describesSetCode } from "../../shared/sets.ts";

const at = "2026-12-23T19:13:00.000Z";
const criteria = parseCardSearch({ name: "Sylveon ex", number: "156/131", set: "Prismatic Evolutions", finish: "holo", condition: "any" });
const card: any = { id: "tcgdex:sv08.5-156", catalogId: "sv08.5-156", name: "Sylveon ex", number: "156/131", set: "Prismatic Evolutions", source: "tcgdex", finishes: ["holo"],
    exclusiveFinish: "holo", sourceUrl: "https://api.tcgdex.net/v2/en/cards/sv08.5-156" };
function review(stamp: [string, string], issues: string[] = []) {
    const details: any = { id: "v1|120000000020|0", title: "Sylveon ex 156/131 Prismatic Evolutions Holo NM", url: "https://www.ebay.com/itm/120000000020",
        images: ["https://i.ebayimg.com/images/g/pre1/s-l1600.jpg"], price: 300, shipping: 0, shippingDestination: null, buyingOption: "FIXED_PRICE", bids: 0, endTime: null,
        seller: { username: "fixture", feedbackPercentage: 100, feedbackScore: 1000 }, condition: "Ungraded", cardCondition: null, conditionNotes: [], availability: "ACTIVE", aspects: {}, retrievedAt: at };
    const photo = (field: string, value: string) => ({ field, value, source: "photo", photoIndex: 1, evidence: value });
    return reconcileListingReading({ observations: [photo("name", "Sylveon ex"), photo("number", "156/131"), photo("language", "English"), photo("finish", "holo"),
        { field: "set", value: "Prismatic Evolutions", source: "title", photoIndex: null, evidence: "Prismatic Evolutions" }],
    issues, unreadableFields: ["year", "grader", "grade"], printingAssessment: { release: "other", edition: null, confidence: "high", observations: [
        ["anniversary-mark", "absent", "No Pikachu anniversary logo on front"], ["expansion-symbol", "present", "PRE set code beside 156/131"], ["copyright-line", "present", "2025 Pokemon"],
        ["edition-stamp", "absent", "No edition stamp"], ["front-layout", "present", "Complete card front"], ["variant-stamp", ...stamp],
    ].map(([feature, value, evidence]) => ({ feature, value, photoIndices: [1], evidence })) } } as any, details, criteria, [{ index: 1, url: details.images[0] }], at, null, undefined, [], card);
}
test("the set code printed beside the number is not a stamp", () => {
    for (const note of ["Boxed “PRE EN” marking is printed near the lower-left edge.", "“PRE” prerelease stamp printed beside the number.", "Visible PRE EN stamp beside the lower-left collector number",
        "A printed “PRE EN” stamp is visible beside the H mark and collector number."]) for (const issues of [[], ["special-printing"]]) {
        const result = review(["present", note], issues);
        assert.equal(result.verdict, "likely-match", `${note} ${result.warnings.join(" | ")}`);
    }
    for (const note of ["Foil PRERELEASE stamp at the lower right of the artwork", "PRERELEASE stamp printed at lower left of card front", "“STAFF” stamp beside the number"])
        assert.equal(review(["present", note]).verdict, "conflicting-evidence", note);
    // A flag with no stamp behind it still stands.
    assert.notEqual(review(["absent", "No extra stamp"], ["special-printing"]).verdict, "likely-match");
    for (const note of ["“PRE” lettering in foil on the artwork", "“PRE EN” set code and a gold STAFF stamp", "“PRE EN” and “PRERELEASE”", "Pre-release stamp", "Snowflake stamp near PRE EN", "“PRE EN” beside the number; second mark “2023”", ""])
        assert.equal(describesSetCode(note), false, note);
});

const concerns = (kind: string, evidence: string) => validateConditionReading({
    conditionAssessment: { condition: "lightly-played", grade: 6, cgcGrade: 6.5, summary: "Light wear on the edges.", confidence: "medium", coverage: { front: true, back: true, surface: true },
        findings: ["front", "back", "corners", "edges", "surface", "centering"].map((area, i) => ({ area, detail: `Light wear on the ${area}.`, photoIndices: area === "back" ? [2] : [1], severity: "minor" })) },
    identityConcerns: [{ kind, photoIndices: [1], evidence }] }, 2).concerns;
test("one number written two ways is not a concern about the card", () => {
    for (const kind of ["different-card", "different-release"]) {
        for (const note of ["Title says 005/132, while the photographed card reads 5/132.", "Photo number is 5/132; title states 005/132.", "Title says TG05/TG30; photographed card number is TG5/TG30."]) assert.equal(concerns(kind, note).length, 0, note);
        for (const note of ["Title says 006/132; the photographed card reads 5/132.", "Title says 5/132; the card reads 5/130.", "Title says TG05/TG30; the card reads 5/30.", "Title says 005/132; the card reads 5/132 with a Celebrations logo.",
            "The card reads 5/132."]) assert.equal(concerns(kind, note).length, 1, note);
    }
    assert.equal(concerns("multiple-copies", "Photo 1 shows 005/132; photo shows 5/132.").length, 1);
});
