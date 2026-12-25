import assert from "node:assert/strict";
import test from "node:test";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { reconcileListingReading } from "../../server/search/listing-review.ts";

const at = "2026-12-25T14:23:00.000Z";
interface Shown { name?: string; number?: string; set?: string; copyright?: string; finish?: string; numberPhoto?: number; symbolPhoto?: number; symbol?: string; card?: object; stamp?: string; anniversary?: string; noSet?: boolean }
function review({ name = "Houndoom", number = "H11/H32", set = "Aquapolis", copyright, finish = "holo", numberPhoto = 1, symbolPhoto = 1, symbol = "Small expansion mark visible beside the collector number", card, stamp, anniversary, noSet }: Shown) {
    const details: any = { id: "v1|120000000070|0", title: noSet ? `${name} ${number}` : `${name} ${number} ${set} Holo`, url: "https://www.ebay.com/itm/120000000070", images: [1, 2].map(n => `https://i.ebayimg.com/images/g/twin${n}/s-l1600.jpg`),
        price: 300, shipping: 0, shippingDestination: null, buyingOption: "FIXED_PRICE", bids: 0, endTime: null, seller: { username: "fixture", feedbackPercentage: 100, feedbackScore: 1000 },
        condition: "Ungraded", cardCondition: null, conditionNotes: [], availability: "ACTIVE", aspects: {}, retrievedAt: at };
    const photo = (field: string, value: string, photoIndex = 1) => ({ field, value, source: "photo", photoIndex, evidence: value });
    const mark = (feature: string, value: string, evidence: string, index = 1) => ({ feature, value, photoIndices: [index], evidence });
    return reconcileListingReading({ observations: [photo("name", name), photo("number", number, numberPhoto), photo("language", "English"), photo("finish", finish),
        ...(noSet ? [] : [{ field: "set", value: set, source: "title", photoIndex: null, evidence: set }])], issues: stamp || anniversary ? ["special-printing"] : [], unreadableFields: ["year", "grader", "grade"],
    printingAssessment: { release: "other", edition: null, confidence: "medium", observations: [anniversary ? mark("anniversary-mark", "present", anniversary) : mark("anniversary-mark", "absent", "No Pikachu logo"), mark("expansion-symbol", "present", symbol, symbolPhoto),
        copyright ? mark("copyright-line", "present", copyright) : mark("copyright-line", "unreadable", "Small print is blurred"), mark("edition-stamp", "absent", "No edition stamp"),
        mark("front-layout", "present", "Complete card front"), stamp ? mark("variant-stamp", "present", stamp) : mark("variant-stamp", "absent", "No added stamp")] } } as any, details,
    parseCardSearch({ name, number, set, finish: "holo", condition: "any" }), details.images.map((url: string, i: number) => ({ index: i + 1, url })), at, null, undefined, [], card as any);
}
test("a holo with the same number in Aquapolis and Skyridge needs its copyright year", () => {
    const early = "©1995-2002 Nintendo, Creatures, GAMEFREAK. ©1999-2002 Wizards.", late = "©1995-2003 Nintendo, Creatures, GAMEFREAK. ©1999-2003 Wizards.";
    assert.equal(review({ copyright: early }).verdict, "likely-match");
    assert.equal(review({ copyright: late }).verdict, "conflicting-evidence", "a Skyridge card sold as Aquapolis");
    assert.equal(review({ copyright: late, set: "Skyridge" }).verdict, "likely-match");
    assert.equal(review({ copyright: early, set: "Skyridge", name: "Arcanine", number: "H2/H32" }).verdict, "conflicting-evidence");
    assert.equal(review({}).verdict, "unclear", "no year read: open, never ruled out");
    assert.equal(review({ name: "Espeon", number: "H9/H32" }).verdict, "likely-match", "one card has this number");
});
test("a holo-only card stays a holo when its number or symbol was read from a close-up", () => {
    const card = { catalogId: "neo4-6", name: "Dark Gengar", number: "6/105", set: "Neo Destiny", year: 2002, finishes: ["holo"], exclusiveFinish: "holo", sourceUrl: "https://api.tcgdex.net/v2/en/cards/neo4-6" };
    const flat = { name: "Dark Gengar", number: "6/105", set: "Neo Destiny", finish: "non-holo", copyright: "©1995-2000 Nintendo, Creatures, GAMEFREAK", card };
    for (const close of [{ numberPhoto: 2 }, { numberPhoto: 2, symbolPhoto: 2 }]) assert.equal(review({ ...flat, ...close }).verdict, "likely-match", JSON.stringify(close));
    assert.equal(review({ ...flat, symbolPhoto: 2 }).verdict, "conflicting-evidence", "the symbol is on a photo that shows neither name nor number");
    assert.equal(review({ ...flat, numberPhoto: 2, symbol: "Team Rocket symbol" }).verdict, "conflicting-evidence", "another set's symbol");
    assert.equal(review({ ...flat, numberPhoto: 2, card: { ...card, exclusiveFinish: undefined, finishes: ["holo", "non-holo"] } }).verdict, "conflicting-evidence", "sold in both");
});
test("the e-Reader logo in the lower-left corner is no stamp and no anniversary logo", () => {
    const latias = { name: "Latias ex", number: "93/97", set: "Dragon", copyright: "©2003 Pokémon/Nintendo" };
    const seen = (change: Shown) => review({ ...latias, ...change });
    for (const stamp of ["Distinctive blue-and-gold emblem printed at the lower-left of the card.", "Dark swirl logo at bottom left", "e-Reader logo", "Decorative glitter border and blue-gold emblem extend beyond the standard card face."]) assert.equal(seen({ stamp }).verdict, "likely-match", stamp);
    assert.equal(seen({ anniversary: "Pikachu-head anniversary logo lower left" }).verdict, "likely-match");
    assert.equal(review({ name: "Mewtwo", number: "20/165", set: "Expedition Base Set", stamp: "Black emblem at the lower left corner" }).verdict, "likely-match");
    for (const stamp of ["World Championships 2004 logo at the lower left", "STAFF stamp at the lower left", "Gold emblem over the artwork"]) assert.equal(seen({ stamp }).verdict, "conflicting-evidence", stamp);
    assert.equal(seen({ anniversary: "Pikachu-head logo with 30 at the lower left" }).verdict, "conflicting-evidence");
    assert.equal(seen({ anniversary: "Pikachu-head anniversary logo lower left", copyright: "©2026 Pokémon" }).verdict, "conflicting-evidence", "a later reprint");
    assert.notEqual(seen({ anniversary: "Pikachu-head anniversary logo lower left", copyright: undefined }).verdict, "conflicting-evidence", "no year read: open, not ruled out");
    assert.equal(seen({ set: "Neo Destiny", number: "6/105", name: "Dark Gengar", stamp: "Emblem at the lower left" }).verdict, "conflicting-evidence", "a set without the logo");
});
test("the energy symbol beside the resistance is no stamp", () => {
    const gengar = { name: "Dark Gengar", number: "6/105", set: "Neo Destiny" };
    assert.equal(review({ ...gengar, stamp: "An orange circular mark appears over the resistance area, unlike the printed symbols." }).verdict, "likely-match");
    for (const stamp of ["Gold STAFF stamp over the resistance area", "Round \u201cWINNER\u201d mark beside the retreat cost", "An orange circular mark over the artwork"])
        assert.equal(review({ ...gengar, stamp }).verdict, "conflicting-evidence", stamp);
});
test("a holo-only card stays a holo when the seller names no set", () => {
    const card = { catalogId: "neo4-6", name: "Dark Gengar", number: "6/105", set: "Neo Destiny", year: 2002, finishes: ["holo"], exclusiveFinish: "holo", sourceUrl: "https://api.tcgdex.net/v2/en/cards/neo4-6" };
    const flat = { name: "Dark Gengar", number: "6/105", set: "Neo Destiny", finish: "non-holo", copyright: "\u00a91995-2000 Nintendo, Creatures, GAMEFREAK", card, noSet: true };
    assert.notEqual(review(flat).verdict, "conflicting-evidence");
    assert.equal(review({ ...flat, symbol: "Team Rocket symbol" }).verdict, "conflicting-evidence", "another set's symbol");
    assert.equal(review({ ...flat, card: { ...card, exclusiveFinish: undefined, finishes: ["holo", "non-holo"] } }).verdict, "conflicting-evidence", "sold in both");
});
