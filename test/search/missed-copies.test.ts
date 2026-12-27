import assert from "node:assert/strict";
import test from "node:test";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { resolveCatalog } from "../../server/search/catalog/catalog.ts";
import { reconcileListingReading, validateListingReading } from "../../server/search/listing-review.ts";
import { compareCardNumbers } from "../../shared/card-number.ts";
import { agreeingNotes } from "../../shared/condition-wording.ts";

// Right copies that Find left out of the searches of December 25.
const at = "2026-12-25T16:45:00.000Z";
const listing = (title: string): any => ({ id: "v1|120000000095|0", title, url: "https://www.ebay.com/itm/120000000095", images: ["https://i.ebayimg.com/images/g/missed1/s-l1600.jpg", "https://i.ebayimg.com/images/g/back/s-l1600.jpg"],
    price: 9, shipping: 0, shippingDestination: null, buyingOption: "FIXED_PRICE", bids: 0, endTime: null, seller: { username: "fixture", feedbackPercentage: 100, feedbackScore: 1000 },
    condition: "Ungraded", cardCondition: null, conditionNotes: [], availability: "ACTIVE", aspects: {}, retrievedAt: at });
const photo = (field: string, value: string, evidence = value) => ({ field, value, source: "photo", photoIndex: 1, evidence });
const printing = (symbol: string) => ({ release: "other", edition: null, confidence: "high", observations: [
    ["anniversary-mark", "absent", "No anniversary logo on the front"], ["expansion-symbol", "present", symbol], ["copyright-line", "present", "Copyright line"],
    ["edition-stamp", "absent", "No edition stamp"], ["front-layout", "present", "Complete card front"], ["variant-stamp", "absent", "No extra stamp"],
].map(([feature, value, evidence]) => ({ feature, value, photoIndices: [1], evidence })) });

test("the regulation letter and set code beside a number are not part of it", () => {
    for (const [read, wanted, same] of [["E 095/203", "95/203", true], ["E095/203", "95/203", true], ["PFL EN 125/094", "125/94", true], ["I PFL EN 125/094", "125/94", true],
        ["E 094/203", "95/203", false], ["H9/H32", "9/32", false], ["H09/H32", "H9/H32", true], ["TG05/TG30", "5/30", false], ["GG44/GG70", "44/70", false], ["RC5/RC25", "5/25", false], ["SWSH095", "95", false], ["SVP EN 044", "44/198", false]] as const)
        assert.equal(compareCardNumbers(read, wanted), same, `${read} and ${wanted}`);
});

test("a Pokédex number read as the card number doesn't make it another card", () => {
    const criteria = parseCardSearch({ name: "Kabutops", number: "24/62", set: "Fossil", finish: "non-holo", edition: "unlimited", condition: "any" });
    const read = (...numbers: string[]) => reconcileListingReading({ observations: [photo("name", "Kabutops"), ...numbers.map(number => photo("number", number)), photo("language", "English"), photo("finish", "non-holo", "No foil in the artwork"),
        { field: "set", value: "Fossil", source: "title", photoIndex: null, evidence: "Fossil" }], issues: [], unreadableFields: ["year", "grader", "grade", "edition"], printingAssessment: printing("Fossil symbol") } as any,
        listing("Kabutops 24/62 Rare Fossil"), criteria, [{ index: 1, url: "https://i.ebayimg.com/images/g/missed1/s-l1600.jpg" }], at);
    assert.equal(read("#141").verdict, "unclear", "the number is still to be read");
    assert.equal(read("24/62", "141").verdict, "likely-match");
    assert.equal(read("9").verdict, "conflicting-evidence", "the holo is 9/62");
    assert.equal(read("141/165").verdict, "conflicting-evidence");
});

test("the set code with EN printed on newer cards shows an English card", () => {
    const read = (evidence: string, language: any[] = []) => validateListingReading({ observations: [photo("name", "Mega Charizard X ex"), photo("number", "125/094", evidence), ...language], issues: [],
        unreadableFields: ["set", "finish", "edition", "year", "grader", "grade", ...(language.length ? [] : ["language"])], printingAssessment: printing("Set code beside the number") }, listing("Mega Charizard X ex 125/094"), 1, true);
    const language = (value: ReturnType<typeof read>) => value.observations.filter(item => item.field === "language").map(item => item.value);
    assert.deepEqual(language(read("PFL EN 125/094")), ["English"]);
    assert.equal(read("PFL EN 125/094").unreadableFields.includes("language"), false);
    assert.deepEqual(language(read("PFL JP 125/094")), []);
    assert.deepEqual(language(read("Printed 125/094")), []);
    assert.deepEqual(language(read("PFL EN 125/094", [photo("language", "German", "Attack text")])), ["German"], "a language that was read stands");
});

test("a Pokémon GX or EX that the catalog lists as plain is a holo", async () => {
    const find = (name: string, variants: object, finish: "holo" | "any" = "any") => resolveCatalog({ name, number: "170/181", set: "Team Up", finish }, { preferred: null, read: async () => null, write: async () => {},
        fetch: async (url: string) => url.includes("/sets/") ? { id: "sm9", name: "Team Up", releaseDate: "2019-02-01", cardCount: { official: 181, total: 196 } }
            : url.includes("/cards/") ? { id: "sm9-170", localId: "170", name, set: { id: "sm9", name: "Team Up" }, variants, variants_detailed: [{ type: "normal", size: "standard" }] }
            : url.includes("/sets") ? [{ id: "sm9", name: "Team Up" }] : [{ id: "sm9-170", localId: "170", name }] } as any);
    const plain = { firstEdition: false, holo: false, normal: true, reverse: false, wPromo: false };
    for (const name of ["Latias & Latios GX", "Venusaur EX", "Jolteon-EX", "Ninetales BREAK"]) {
        const card = (await find(name, plain, "holo")).candidates[0];
        assert.deepEqual([card?.finishes, card?.exclusiveFinish], [["holo"], "holo"], name);
    }
    assert.deepEqual((await find("Pidgey", plain)).candidates[0]?.finishes, ["non-holo"]);
    assert.deepEqual((await find("Latias & Latios GX", { ...plain, holo: true })).candidates[0]?.finishes, ["holo", "non-holo"], "a plain one the catalog lists beside a holo is left alone");
});

test("the notes of a near mint copy don't say that its wear keeps it out of near mint", () => {
    // Dark Machamp 27/82, December 25: the first pick, graded 8.
    const note = (summary: string, condition: "near-mint" | "lightly-played" | "mint") => agreeingNotes({ condition, grade: 8, summary, findings: [] as { detail: string }[] } as any).summary;
    assert.equal(note("Light back whitening keeps it out of Near Mint.", "near-mint"), "Light back whitening keeps it out of Mint.");
    assert.equal(note("Light back whitening keeps the card below near mint.", "near-mint"), "Light back whitening keeps the card below mint.");
    assert.equal(note("Light back whitening keeps it out of Near Mint.", "lightly-played"), "Light back whitening keeps it out of Near Mint.");
    assert.equal(note("A pinpoint keeps it from Mint.", "mint"), "A pinpoint keeps it from Mint.");
});
