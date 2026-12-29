import { DEFAULT_SHIPPING_ZIP } from "../../shared/shipping-zip.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { createListingReviewer as createRealListingReviewer, ListingReviewError, reconcileListingReading, validateListingReading } from "../../server/search/listing-review.ts";
import { clearStampArea, originalPrinting } from "./printing-fixture.ts";
import { conflicts, same } from "../../server/search/identity-values.ts";
import { recommendable } from "../../server/search/listing-condition.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { getAiUsageContext } from "../../server/ai/usage-context.ts";
import { getProviderContext } from "../../server/lib/provider-context.ts";
import { AiSpendingError } from "../../server/ai/spending.ts";
import { StorageUnavailableError } from "../../server/storage/config.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import type { IdentityField } from "../../shared/listing-review.ts";

const at = "2026-11-27T19:00:00.000Z";
const createListingReviewer: typeof createRealListingReviewer = (overrides = {}) => createRealListingReviewer({ save: async (_search, _criteria, review) => review, ...overrides });
const criteria = parseCardSearch({ name: "Mewtwo", number: "10/102", set: "Base Set", year: 1999, edition: "unlimited", finish: "holo" });
const details: ListingDetails = { id: "v1|120000000001|0", title: "1999 Mewtwo 10/102 Base Set Unlimited Holo", url: "https://www.ebay.com/itm/120000000001",
    images: ["https://i.ebayimg.com/images/g/fixture/s-l1600.jpg"], price: 25, shipping: 4, shippingDestination: null, buyingOption: "FIXED_PRICE", bids: 0, endTime: null,
    seller: { username: "fixture", feedbackPercentage: 99.9, feedbackScore: 100 }, condition: "Ungraded", cardCondition: "Near mint or better", conditionNotes: [], availability: "ACTIVE",
    aspects: { "Card Name": "Mewtwo", "Card Number": "10/102", Set: "Base Set", "Year Manufactured": "1999" } };
const photo = (field: IdentityField, value: string) => ({ field, value, source: "photo" as const, photoIndex: 1, evidence: `Readable ${field}: ${value}` });
const title = (field: IdentityField, value: string, evidence = value) => ({ field, value, source: "title" as const, photoIndex: null, evidence });
const reading = () => ({ observations: [photo("name", "Mewtwo"), photo("number", "10/102"), photo("language", "English"), title("finish", "holo", "Holo"), title("edition", "unlimited", "Unlimited")], issues: [],
    unreadableFields: ["set", "year", "grader", "grade"] as IdentityField[], printingAssessment: originalPrinting() });
const photos = [{ index: 1, url: details.images[0]! }];

test("Surfing Pikachu Wizards promo shows 28 on the card while the catalog lists 28/53", () => {
    const name = "Surfing Pikachu", set = "Wizards Black Star Promos";
    const target = parseCardSearch({ name, set, number: "28/53", finish: "non-holo" });
    const listing = { ...details, title: "Surfing Pikachu #28 WOTC Promo Non-Holo", aspects: { Set: "WoTC Promo", "Card Number": "28" } };
    const views = [...photos, { index: 2, url: "https://i.ebayimg.com/images/g/back/s-l1600.jpg" }];
    const assessment: import("../../shared/listing-review.ts").ConditionAssessment = {
        condition: "near-mint", grade: 8, cgcGrade: 8, summary: "Clean surfaces.", confidence: "high",
        coverage: { front: true, back: true, surface: true },
        findings: (["front", "back", "corners", "edges", "surface"] as const).map(area =>
            ({ area, severity: "none-visible", detail: "Clear view.", photoIndices: [area === "back" ? 2 : 1] })),
    };
    const judge = (number = "28", language = "English", grader = "raw", seller: ListingDetails = listing, conditionAssessment = assessment, gallery = views, numberIndex = 1) =>
        reconcileListingReading({ observations: [photo("name", name), { ...photo("number", number), photoIndex: numberIndex }, photo("language", language),
            photo("grader", grader), photo("finish", "non-holo")], issues: [], conditionAssessment }, seller, target, gallery, at);
    const good = judge();
    assert.equal(good.eligibleForComparison, true, JSON.stringify(good.remainingQuestions));
    assert.equal(good.resolvedIdentity?.find(o => o.field === "number")?.value, "28");
    assert.equal(judge("#28").eligibleForComparison, true);
    assert.equal(recommendable({ ...good, conditionAssessment: assessment }), true);
    for (const index of [2, 99]) assert.equal(judge("28", "English", "raw", listing, assessment, views, index).eligibleForComparison, false);
    assert.equal(judge("28", "English", "raw", { ...listing, title: "Surfing Pikachu #28", aspects: {} }).eligibleForComparison, false);
    for (const title of ["Surfing Pikachu 111/108", "Surfing Pikachu #28 Reverse Holo", "Surfing Pikachu #28 Holo"])
        assert.equal(judge("28", "English", "raw", { ...listing, title }).eligibleForComparison, false, title);
    const duplicate = [...photos, { index: 2, url: photos[0]!.url.replace("1600", "500") }];
    assert.equal(judge("28", "English", "raw", listing, assessment, duplicate).eligibleForComparison, false);
    assert.equal(judge("28", "English", "raw", { ...listing, shipping: null }).eligibleForComparison, false);
    for (const index of [1, 99]) {
        const invalidBack = { ...assessment, findings: assessment.findings.map(f => f.area === "back" ? { ...f, photoIndices: [index] } : f) };
        assert.equal(judge("28", "English", "raw", listing, invalidBack).eligibleForComparison, false);
    }
    assert.equal(same("number", "28", "28/53"), false);
    for (const other of ["111/108", "28/54", "264/XY-P", "29"]) assert.equal(judge(other).eligibleForComparison, false, other);
    assert.equal(judge("28", "Japanese").eligibleForComparison, false);
    assert.equal(judge("28", "English", "PSA").eligibleForComparison, false);
    assert.equal(judge("28", "English", "raw", { ...listing, title: "Surfing Pikachu 111/108 Evolutions" }).eligibleForComparison, false);
    for (const Set of ["Black Star Promo", "Evolutions", "XY Black Star Promos"]) {
        assert.equal(judge("28", "English", "raw", { ...listing, title: "Surfing Pikachu #28", aspects: { ...listing.aspects, Set } }).eligibleForComparison, false, Set);
    }
    for (const title of ["Surfing Pikachu WOTC Promo #28 PSA 9", "Japanese Surfing Pikachu #28", "Surfing Pikachu #28 Reprint"])
        assert.equal(judge("28", "English", "raw", { ...listing, title }).eligibleForComparison, false, title);
    for (const back of [[], [{ area: "back" as const, severity: "unassessable" as const, detail: "Hidden", photoIndices: [2] }]]) {
        const hidden = { ...assessment, coverage: { ...assessment.coverage, back: false },
            findings: [...assessment.findings.filter(f => f.area !== "back"), ...back] };
        assert.equal(recommendable({ ...good, conditionAssessment: hidden }), false);
        assert.equal(judge("28", "English", "raw", listing, hidden).eligibleForComparison, false);
    }
});

test("EX set abbreviations match only the whole expansion name", () => {
    for (const set of ["Dragon", "Sandstorm", "Hidden Legends"]) {
        for (const short of [set, "Pokémon " + set, "Pokemon EX " + set]) {
            assert.ok(same("set", short, "EX " + set), short);
            assert.equal(conflicts("set", "EX " + set, short), false, short);
        }
    }
    for (const other of ["Dragon Frontiers", "EX Dragon Frontiers", "Dragons Exalted", "EX Sandstorm",
        "Dragon World Championships", "Dragon (promo)", "Dragon EX", "Dragon Majesty", "Dragon 1st Edition"])
        assert.ok(conflicts("set", other, "EX Dragon"), other);
    assert.ok(conflicts("set", "Unlisted", "EX Unlisted"));
    assert.ok(conflicts("name", "Rayquaza", "Rayquaza ex"));
    for (const [a, b] of [["Charizard ★", "Charizard"], ["Nidoran♀", "Nidoran♂"], ["Rayquaza δ", "Rayquaza"]])
        assert.ok(conflicts("name", a, b));
    assert.ok(same("finish", "Rev. Holo", "reverse-holo"));
    assert.ok(conflicts("finish", "Rev. Holo", "holo"));
    assert.ok(same("finish", "Regular Holo", "holo"));
    assert.ok(same("finish", "Regular Holo Rare", "holo"));
    assert.ok(same("finish", "Holo (Reverse)", "reverse-holo"));
    assert.ok(conflicts("finish", "Holo (Reverse)", "holo"));
    assert.ok(same("finish", "Rev. Holo Rare", "reverse-holo"));
    assert.ok(same("finish", "Non-Holo Rare", "non-holo"));
    assert.ok(conflicts("finish", "Regular Holo", "non-holo"));
});

test("short EX Dragon titles still need the correct photographed identity and printing", () => {
    for (const [name, number] of [["Rayquaza ex", "97/97"], ["Charizard", "100/97"]] as const) {
        const target = parseCardSearch({ name, number, set: "EX Dragon", finish: "holo" });
        const seller = { ...details, title: name + " " + number + " Dragon Holo", aspects: {} };
        const observations = [photo("name", name), photo("number", number), photo("language", "English"),
            photo("grader", "raw"), photo("finish", "holo"), title("set", "Dragon")];
        const read = (rows = observations, printingAssessment = clearStampArea(), special = false) =>
            reconcileListingReading({ observations: rows, issues: special ? ["special-printing"] : [], printingAssessment },
                seller, target, photos, at);
        const ordinary = clearStampArea();
        ordinary.observations.push({ feature: "front-layout", value: "present", photoIndices: [1],
            evidence: "Ordinary e-Reader logo and dot-code border." });
        assert.equal(read(observations, ordinary).verdict, "likely-match");
        const noFinish = observations.filter(row => row.field !== "finish");
        for (const finish of ["Holo (Reverse)", "Holo (Rev)", "Holo [Rev.]", "Holo - Reverse",
            "Reverse - Holo", "Rev. - Holo", "Reverse  Holo", "ReverseHolo", "Rev. – Holo", "Reverse\tHolo"]) {
            const evidence = { observations: noFinish, issues: [], printingAssessment: ordinary };
            const listing = { ...seller, title: seller.title.replace(/Holo$/, finish) };
            const regular = reconcileListingReading(evidence, listing, target, photos, at);
            assert.equal(regular.eligibleForComparison, false, listing.title);
            assert.ok(regular.observations.some(o => o.field === "finish" && o.source === "title" && o.value === "reverse-holo"), listing.title);
        }
        const noTitleSet = observations.filter(o => o.field !== "set");
        for (const short of ["Dragon", "Pokémon Dragon"]) {
            const byPhoto = read([...noTitleSet, photo("set", short)], ordinary);
            assert.equal(byPhoto.eligibleForComparison, true, byPhoto.warnings.join(", "));
            const byAspect = reconcileListingReading({ observations: noTitleSet, issues: [], printingAssessment: ordinary },
                { ...seller, aspects: { Set: short } }, target, photos, at);
            assert.equal(byAspect.eligibleForComparison, true, byAspect.warnings.join(", "));
        }
        assert.notEqual(read(observations, ordinary, true).verdict, "likely-match");
        for (const [field, value] of [["name", "Golem ex"], ["number", "91/97"], ["number", "97/101"],
            ["set", "EX Dragon Frontiers"], ["set", "World Championships Deck 2004"], ["language", "Japanese"],
            ["finish", "reverse-holo"], ["finish", "Rev. Holo"], ["finish", "non-holo"], ["grader", "PSA"]] as const) {
            const rows = [...observations.filter(row => row.field !== field), photo(field, value)];
            assert.notEqual(read(rows).verdict, "likely-match", value);
        }
        for (const field of ["number", "name", "set"]) assert.notEqual(read(observations.filter(row => row.field !== field)).verdict, "likely-match", field);
        for (const value of ["present", "unreadable"] as const) {
            const marked = structuredClone(ordinary);
            marked.observations[0] = { feature: "variant-stamp", value, photoIndices: [1],
                evidence: value === "present" ? "Separate STAFF stamp on art." : "Glare covers artwork." };
            assert.notEqual(read(observations, marked).verdict, "likely-match", value);
        }
    }
});

test("Clefairy 336871154841 Base Set title cannot override the photographed Base Set 2 symbol", () => {
    for (const symbol of [false, true]) {
        const printing = originalPrinting();
        if (symbol) printing.observations = printing.observations.map(o => o.feature === "expansion-symbol"
            ? { ...o, value: "present", evidence: "Base Set 2 symbol under artwork." } : o);
        const result = reconcileListingReading({ ...reading(), observations: [photo("name", "Clefairy"), title("number", "005/102")],
            printingAssessment: printing }, { ...details, title: "Clefairy Base Set 005/102", aspects: {} },
            { ...criteria, name: "Clefairy", number: "005/102" }, photos, at);
        assert.equal(result.printingStatus, symbol ? "conflicting" : "supported");
        if (symbol) assert.equal(result.eligibleForComparison, false);
    }
});

test("Pichu: a disclaimed duplicate collector fraction is not a slab grade", () => {
    const grade = { ...photo("grade", "12/111"), evidence: "Printed number is not a grading label" };
    const raw = { ...reading(), observations: [photo("name", "Pichu"), grade, photo("number", "12/111"),
        photo("grader", "raw"), ...reading().observations.slice(2)] };
    const before = JSON.stringify(raw);
    const result = validateListingReading(raw, details, 2, true);
    assert.ok(result.observations.some(row => row.field === "number" && row.value === "12/111"));
    assert.ok(result.unreadableFields?.includes("grade"));
    assert.ok(!result.observations.some(row => row.field === "grade"));
    assert.equal(JSON.stringify(raw), before);
    const collector = { ...grade, evidence: "Printed collector number: 12/111" };
    const duplicate = validateListingReading({ ...raw, observations: raw.observations.map(row =>
        row === grade ? collector : row) }, details, 2, true);
    assert.ok(duplicate.unreadableFields?.includes("grade"));
    assert.ok(!duplicate.observations.some(row => row.field === "grade"));
    for (const change of [{ value: "8" }, { value: "13/111" }, { photoIndex: 2 }, { evidence: "Label reads 12/111" }]) {
        const observations = raw.observations.map(row => row === grade ? { ...grade, ...change } : row);
        assert.throws(() => validateListingReading({ ...raw, observations }, details, 2, true), /usable evidence/);
    }
    const slab = raw.observations.map(row => row.field === "grader" ? photo("grader", "PSA") : row);
    assert.throws(() => validateListingReading({ ...raw, observations: slab }, details, 2, true), /usable evidence/);
});

test("a 1st Edition stamp described in the grade slot is dropped, never the whole paid check", () => {
    // Dark Raichu 83/82, December 23: seven of 49 full checks were lost this way.
    const base = reading();
    const check = (grade: object, grader = "raw") => validateListingReading({ ...base,
        unreadableFields: [...new Set([...base.unreadableFields, "grade"])],
        observations: [...base.observations.filter(row => row.field !== "grade" && row.field !== "grader"), photo("grader", grader), { ...photo("grade", "9"), ...grade }] }, details, 1, true);
    const stamp = "1st Edition stamp beside the artwork.";
    for (const grade of [{ value: "1", evidence: "The 1 in the circle is an edition stamp, not a grade." },
        ...["1st Edition", "1st Edition stamp visible; no grade label", "1st Edition stamp is visible; no numerical grade shown",
            "1st Edition stamp; no numeric grade shown", "1st Edition mark visible; no graded label or numeric grade shown"].map(value => ({ value, evidence: stamp }))]) {
        const result = check(grade);
        assert.ok(!result.observations.some(row => row.field === "grade"));
        assert.ok(result.unreadableFields?.includes("grade"));
        assert.ok(result.observations.some(row => row.field === "number" && row.source === "photo"));
    }
    for (const grade of [{ value: "9", evidence: "Label reads 9." }, { value: "1", evidence: stamp }, { value: "1st Edition 9", evidence: stamp },
        { value: "1st Edition", evidence: "PSA label reads 1st Edition 9." }]) assert.throws(() => check(grade), /usable evidence/);
    assert.throws(() => check({ value: "1st Edition", evidence: stamp }, "PSA"), /usable evidence/);
});

test("an empty title grade cannot erase valid photo evidence or establish a numeric grade", () => {
    const base = reading();
    const emptyGrade = title("grade", "", "No numeric grade stated");
    const raw = { ...base, unreadableFields: base.unreadableFields.filter(f => f !== "grade"),
        observations: [...base.observations, photo("grader", "raw"), emptyGrade] };
    const accepted = validateListingReading(raw, details, 1, true);
    assert.ok(accepted.unreadableFields?.includes("grade"));
    assert.ok(!accepted.observations.some(row => row.field === "grade"));
    assert.ok(accepted.observations.some(row => row.field === "number" && row.source === "photo"));
    assert.throws(() => validateListingReading({ ...raw, observations: [
        ...base.observations, { ...photo("grade", "10"), photoIndex: null, evidence: "No numeric grade shown" },
    ] }, details, 1, true), /usable evidence/);
});

test("unverified seller claims do not erase independent photos or manufacture release years", () => {
    const raw = { ...reading(), observations: [...reading().observations,
        title("grader", "PSA", "No grader listed"), photo("year", "1999")] };
    const before = JSON.stringify(raw);
    const accepted = validateListingReading(raw, details, 1, true);
    assert.ok(accepted.observations.some(item => item.field === "name" && item.source === "photo"));
    assert.ok(!accepted.observations.some(item => item.field === "grader" || item.field === "year"));
    assert.equal(JSON.stringify(raw), before);
    assert.throws(() => validateListingReading({ ...raw, observations: [...raw.observations,
        { ...photo("name", "Charizard"), photoIndex: 99 }] }, details, 1, true), ListingReviewError);
    const conflict = validateListingReading({ ...reading(), observations: [...reading().observations, photo("name", "Charizard")] }, details, 1, true);
    assert.equal(reconcileListingReading(conflict, details, criteria, photos, at).verdict, "conflicting-evidence");
});

test("a photographed raw holder wins over a grader marked unreadable; other overlaps still fail", () => {
    const raw = { ...reading(), observations: [...reading().observations, photo("grader", "raw")] };
    const accepted = validateListingReading(raw, details, 1, true);
    assert.ok(accepted.observations.some(item => item.field === "grader" && item.source === "photo"));
    assert.ok(!accepted.unreadableFields?.includes("grader"));
    assert.throws(() => validateListingReading({ ...raw, unreadableFields: [...raw.unreadableFields, "language"] }, details, 1, true), ListingReviewError);
});

test("a raw grader described with its holder still matches an ungraded search", () => {
    for (const value of ["raw in sleeve/top loader", "Raw card in a top loader", "ungraded, sleeved"]) {
        const result = reconcileListingReading(validateListingReading({ ...reading(), observations: [...reading().observations, photo("grader", value)] }, details, 1), details, criteria, photos, at);
        assert.notEqual(result.verdict, "conflicting-evidence", value);
        assert.equal(result.observations.find(row => row.field === "grader" && row.source === "photo")?.relation, "supports", value);
    }
});

test("readable missing metadata supports identity without becoming a verified deal", () => {
    const before = JSON.stringify(details);
    const result = reconcileListingReading(validateListingReading(reading(), details, 1), details, criteria, photos, at);
    assert.equal(result.verdict, "likely-match");
    assert.equal(result.observations.find(row => row.field === "language")?.source, "photo");
    assert.equal(result.eligibleForComparison, true);
    assert.equal(result.warnings.length, 0);
    assert.deepEqual(result.resolvedQuestions?.map(answer => answer.field).sort(), ["finish", "language"]);
    assert.equal(result.resolvedQuestions?.find(answer => answer.field === "language")?.answer, "English");
    assert.equal(result.refreshedTerms?.total, 29);
    assert.match(result.limitations, /cannot authenticate/);
    assert.equal(JSON.stringify(details), before);
    assert.equal(Object.hasOwn(result, "best"), false);
});

test("Jungle Pidgeot 24/64 printed on the card contradicts a seller title claiming 8/64", () => {
    const target = parseCardSearch({ name: "Pidgeot", number: "8/64", set: "Jungle", edition: "unlimited", finish: "holo" });
    const listing = { ...details, title: "Pidgeot Jungle 8/64 Unlimited Holo", aspects: { "Card Name": "Pidgeot", Set: "Jungle" } };
    const result = reconcileListingReading({ observations: [photo("name", "Pidgeot"), photo("language", "English"),
        photo("number", "24/64"), title("number", "8/64")], issues: [] }, listing, target, photos, at);
    assert.equal(result.eligibleForComparison, false);
});

test("wrong denominator or title/photo/aspect contradictions remain conflicts", () => {
    for (const observation of [photo("number", "10/130"), photo("edition", "first-edition"), photo("name", "Dark Mewtwo"), photo("language", "Japanese"),
        photo("language", "French"), photo("language", "German"), photo("language", "Italian"), photo("number", "4/62")]) {
        const result = reconcileListingReading({ observations: [...reading().observations, observation], issues: [] }, details, criteria, photos, at);
        assert.equal(result.verdict, "conflicting-evidence");
        assert.ok(result.observations.some(row => row.relation === "conflicts"));
    }
    const missingDenominator = reconcileListingReading({ observations: [photo("name", "Mewtwo"), photo("number", "10")], issues: [] }, details, criteria, photos, at);
    assert.notEqual(missingDenominator.verdict, "likely-match");
});

test("special printings, low seller feedback and multiple cards cannot become likely matches", () => {
    for (const issue of ["multiple-cards", "special-printing"] as const)
        assert.equal(reconcileListingReading({ ...reading(), issues: [issue] }, details, criteria, photos, at).verdict, "unclear");
    for (const modified of [{ ...details, title: details.title + " stamped" }, { ...details, seller: { username: "fixture", feedbackPercentage: 0, feedbackScore: 0 } }])
        assert.equal(reconcileListingReading(reading(), modified, criteria, photos, at).verdict, "unclear");
    assert.equal(reconcileListingReading({ observations: [], issues: [] }, details, criteria, photos, at).verdict, "unclear");
    assert.equal(reconcileListingReading(reading(), details, parseCardSearch({ name: "Mewtwo" }), photos, at).verdict, "unclear");
});

test("a seller's stamp word holds a copy back only until the photos show the stamp area", () => {
    const stamped = { ...details, title: details.title + " stamped" };
    const seen = (value: "absent" | "present" | "unreadable", confidence: "high" | "low" = "high") => ({ ...reading(), printingAssessment: { ...originalPrinting(), confidence,
        observations: [...originalPrinting().observations, { ...clearStampArea().observations[0]!, value, evidence: value === "present" ? "PRERELEASE on the artwork" : "The stamp area" }] } });
    assert.equal(reconcileListingReading(seen("absent"), stamped, criteria, photos, at).verdict, "likely-match");
    for (const blocked of [seen("present"), seen("unreadable"), seen("absent", "low"), reading()])
        assert.notEqual(reconcileListingReading(blocked, stamped, criteria, photos, at).verdict, "likely-match");
});

test("citations must refer to a real supplied photo or exact seller quotation", () => {
    for (const observation of [{ ...photo("name", "Mewtwo"), photoIndex: 4 }, photo("year", "1999"), title("finish", "holo", "Imaginary citation"),
        title("number", "4/102", "10/102"), { ...title("name", "Mewtwo"), photoIndex: 1 }])
        assert.throws(() => validateListingReading({ observations: [observation], issues: [] }, details, 1));
    assert.throws(() => validateListingReading({ observations: [], issues: [], verdict: "verified" }, details, 1));
});

const searchId = "a23e726a-0323-442a-bd36-e57d5bed6015";
const input = { listingId: details.id, searchId, criteria };
test("a generic card-back name becomes unconfirmed while real printed-name conflicts remain", async () => {
    const withName = (value: string) => ({ ...reading(), observations: reading().observations.map(row => row.field === "name" ? photo("name", value) : row) });
    for (const value of ["Pokémon card back", "Card back", "Back of the Pokémon card"]) {
        const output = withName(value);
        assert.throws(() => validateListingReading(output, details, 1), /usable evidence/);
        let reads = 0;
        const result = await createListingReviewer({ ready: async () => {}, now: () => new Date(at), details: async () => details,
            images: async urls => [{ url: urls[0]!, dataUrl: "data:image/jpeg;base64,fixture" }], read: async () => { reads++; return output; } })(input);
        assert.equal(reads, 2, "an unusable first look is asked again once, and no more");
        assert.equal(result.verdict, "unclear"); assert.equal(result.eligibleForComparison, false);
        assert.equal(result.observations.some(row => row.field === "name" && row.relation === "conflicts"), false);
    }
    const conflict = reconcileListingReading(validateListingReading(withName("Charizard"), details, 1), details, criteria, photos, at);
    assert.equal(conflict.verdict, "conflicting-evidence");
    assert.ok(conflict.observations.some(row => row.field === "name" && row.value === "Charizard" && row.relation === "conflicts"));
});

test("the common Pokémon back logo is discarded without erasing independent front identity", () => {
    const logo = { ...photo("name", "Pokémon"), photoIndex: 2, evidence: 'Card back shows printed "Pokémon" logo' };
    const saved = { ...reading(), observations: [...reading().observations, logo], issues: ["multiple-cards"] };
    const before = JSON.stringify(saved);
    const valid = validateListingReading(saved, details, 2);
    assert.equal(valid.observations.some(item => item.value === "Pokémon"), false);
    assert.ok(valid.observations.some(item => item.field === "name" && item.value === "Mewtwo"));
    const result = reconcileListingReading(valid, details, criteria, [...photos, { index: 2, url: details.images[0]! }], at);
    assert.equal(result.verdict, "unclear", "the genuine multiple-card concern remains unresolved");
    assert.equal(result.observations.some(item => item.relation === "conflicts"), false);
    assert.equal(JSON.stringify(saved), before, "accepted output is retained unchanged");
    const onlyLogo = validateListingReading({ ...saved, observations: saved.observations.filter(item => item.field !== "name" || item === logo) }, details, 2);
    assert.ok(onlyLogo.unreadableFields?.includes("name"));
});

test("back-only finish evidence is discarded while explicit front finish evidence remains usable", async () => {
    const withFinish = (evidence: string) => ({ ...reading(), observations: reading().observations.map(row => row.field === "finish"
        ? { ...photo("finish", "non-holo"), evidence } : row) });
    const output = withFinish("Card back shown; no foil pattern visible on the back image.");
    assert.throws(() => validateListingReading(output, details, 1), /usable evidence/);
    let reads = 0;
    const result = await createListingReviewer({ ready: async () => {}, now: () => new Date(at), details: async () => details,
        images: async urls => [{ url: urls[0]!, dataUrl: "data:image/jpeg;base64,fixture" }], read: async () => { reads++; return output; } })(input);
    assert.equal(reads, 2, "unsupported finish evidence is asked again once, then left open");
    assert.equal(result.analysisOutcome, "invalid-response"); assert.equal(result.eligibleForComparison, false);
    assert.equal(result.observations.some(row => row.field === "finish" && row.source === "photo"), false);
    const front = withFinish("Front artwork has a clearly matte non-foil surface; the card back is also shown.");
    const conflict = reconcileListingReading(validateListingReading(front, details, 1), details, criteria, photos, at);
    assert.equal(conflict.verdict, "conflicting-evidence");
    assert.ok(conflict.observations.some(row => row.field === "finish" && row.source === "photo" && row.relation === "conflicts"));
});

test("review refreshes server-selected listing/photos and retains original usage attribution", async () => {
    let reads = 0;
    const review = createListingReviewer({ ready: async () => {}, now: () => new Date(at),
        details: async id => { assert.equal(id, details.id); assert.deepEqual(getProviderContext(), { searchId, listingId: id, feature: "find" }); return details; },
        images: async urls => { assert.deepEqual(urls, details.images); return [{ url: urls[0]!, dataUrl: "data:image/jpeg;base64,fixture" }]; },
        read: async body => { reads++; assert.deepEqual(getAiUsageContext(), { searchId, listingId: details.id, find: true, rawSearch: true });
            assert.match(body.instructions, /untrusted data/); assert.doesNotMatch(body.prompt, /criteria|requested/);
            assert.equal(body.images.length, 1); return reading(); },
    });
    assert.equal((await review(input)).verdict, "likely-match"); assert.equal(reads, 1);
    await assert.rejects(review({ ...input, imageUrl: "http://localhost/secrets" }));
    await assert.rejects(review({ ...input, searchId: "fake" }));
    assert.equal(reads, 1);
});

test("unavailable photos and incompatible refreshed listing do not spend AI", async () => {
    let ai = 0, downloads = 0;
    const overrides = { ready: async () => {}, now: () => new Date(at), images: async () => { downloads++; return []; }, read: async () => { ai++; return reading(); } };
    assert.equal((await createListingReviewer({ ...overrides, details: async () => details })(input)).verdict, "unclear");
    assert.equal((await createListingReviewer({ ...overrides, details: async () => ({ ...details, availability: "UNAVAILABLE" }) })(input)).verdict, "conflicting-evidence");
    assert.equal(ai, 0); assert.equal(downloads, 1);
});

test("a first look that stays invalid after one more try is left open without inventing photo evidence", async () => {
    for (const output of [null, { observations: [], issues: [] }]) {
        let reads = 0;
        const schemas: string[] = [];
        const accepted = JSON.stringify(output);
        const result = await createListingReviewer({ ready: async () => {}, now: () => new Date(at), details: async () => ({ ...details, shippingDestination: DEFAULT_SHIPPING_ZIP }),
            images: async urls => [{ url: urls[0]!, dataUrl: "data:image/jpeg;base64,fixture" }],
            read: async request => { reads++; schemas.push(request.schemaName); return output; },
        })(input);
        assert.equal(reads, 2); assert.deepEqual(new Set(schemas), new Set(["listing_identity_reading_v2"]));
        assert.equal(JSON.stringify(output), accepted, "accepted evidence stays unchanged");
        assert.equal(result.verdict, "unclear");
        assert.equal(result.eligibleForComparison, false);
        assert.equal(result.analysisOutcome, "invalid-response");
        assert.equal(result.conditionStatus, "not-reviewed");
        assert.notEqual(result.identityTriage, "plausible", "invalid output cannot authorize a full assessment as a plausible card");
        assert.ok(result.observations.some(row => row.field === "name" && row.value === "Mewtwo" && row.source === "item-specifics"));
        assert.equal(result.observations.some(row => row.source === "photo" || row.value === "Charizard"), false);
        assert.deepEqual(result.photos, photos);
        assert.equal(result.refreshedTerms?.total, 29);
    }
});

test("provider, storage and accounting failures still reject instead of becoming unclear reviews", async () => {
    for (const error of [new Error("provider unavailable"), new StorageUnavailableError(), new AiSpendingError("AI_ACCOUNTING", "accounting unavailable"),
        new ListingReviewError("upstream read failed")]) {
        let reads = 0;
        const review = createListingReviewer({ ready: async () => {}, now: () => new Date(at), details: async () => details,
            images: async urls => [{ url: urls[0]!, dataUrl: "data:image/jpeg;base64,fixture" }],
            read: async () => { reads++; throw error; },
        });
        await assert.rejects(review(input), thrown => thrown === error);
        assert.equal(reads, 1);
    }
    const controller = new AbortController();
    const review = createListingReviewer({ ready: async () => {}, now: () => new Date(at), details: async () => details,
        images: async urls => [{ url: urls[0]!, dataUrl: "data:image/jpeg;base64,fixture" }],
        read: async () => { controller.abort(); return null; },
    });
    await assert.rejects(review(input, controller.signal), { name: "AbortError" });
});

test("cancellation prevents later AI work and storage failure never becomes a replacement request", async () => {
    let ai = 0, downloaded = 0;
    const controller = new AbortController();
    const review = createListingReviewer({ ready: async () => {}, details: async () => { controller.abort(); return details; },
        images: async () => { downloaded++; return []; }, read: async () => { ai++; return reading(); } });
    await assert.rejects(review(input, controller.signal), { name: "AbortError" });
    assert.equal(downloaded, 0); assert.equal(ai, 0);
    const broken = createListingReviewer({ ready: async () => { throw new Error("storage offline"); }, details: async () => { throw new Error("should not fetch"); } });
    await assert.rejects(broken(input), /storage offline/);
});

test("a fresh listing starts with one identity photo and empty photos cost nothing", async () => {
    let downloads = 0, ai = 0;
    const many = [details.images[0]!, details.images[0]!.replace("1600", "500"), ...[2, 3, 4, 5].map(n => `https://i.ebayimg.com/images/g/fixture${n}/s-l1600.jpg`)];
    const dependencies = { ready: async () => {}, now: () => new Date(at),
        images: async (urls: string[]) => { downloads++; assert.equal(urls.length, 1, "triage downloads only the lead photo"); return urls.map(url => ({ url, dataUrl: "fixture" })); },
        read: async () => { ai++; return reading(); } };
    const result = await createListingReviewer({ ...dependencies, details: async () => ({ ...details, images: many }) })(input);
    assert.equal(result.photos.length, 1); assert.equal(result.verdict, "likely-match");
    const empty = await createListingReviewer({ ...dependencies, details: async () => ({ ...details, images: [] }) })(input);
    assert.equal(empty.verdict, "unclear"); assert.equal(downloads, 1); assert.equal(ai, 1);
});

test("slab evidence conflicts with an ungraded request and appended card numbers are normalized", () => {
    assert.equal(reconcileListingReading({ ...reading(), observations: [...reading().observations, photo("grader", "PSA"), photo("grade", "9")] }, details, criteria, photos, at).verdict, "conflicting-evidence");
    const appended = { ...details, aspects: { ...details.aspects, "Card Name": "Mewtwo 10/102" } };
    assert.equal(reconcileListingReading(reading(), appended, criteria, photos, at).verdict, "likely-match");
});

test("incomplete numbers do not conflict and grading descriptions normalize", () => {
    const partial = { ...details, aspects: { ...details.aspects, "Card Number": "10" } };
    const result = reconcileListingReading(reading(), partial, criteria, photos, at);
    assert.equal(result.verdict, "likely-match");
    assert.equal(result.observations.find(row => row.value === "10")?.relation, "inconclusive");
    const slab = { ...details, condition: "Graded", aspects: { ...details.aspects, "Professional Grader": "Professional Sports Authenticator (PSA)", Grade: "9 Mint" } };
    const target = parseCardSearch({ ...criteria, grader: "PSA", grade: "9" });
    assert.equal(reconcileListingReading({ ...reading(), observations: [...reading().observations, photo("grader", "PSA"), photo("grade", "9")] }, slab, target, photos, at).verdict, "likely-match");
});

test("every extracted field is explicitly readable or unreadable, especially language", () => {
    assert.throws(() => validateListingReading({ ...reading(), unreadableFields: ["set", "year", "grader"] }, details, 1), /usable evidence/);
    assert.throws(() => validateListingReading({ ...reading(), unreadableFields: [...reading().unreadableFields, "language"] }, details, 1), /usable evidence/);
    const noLanguage = { ...reading(), observations: reading().observations.filter(row => row.field !== "language"), unreadableFields: [...reading().unreadableFields, "language" as const] };
    const result = reconcileListingReading(validateListingReading(noLanguage, details, 1), details, criteria, photos, at);
    assert.equal(result.verdict, "unclear");
    assert.equal(result.eligibleForComparison, false);
    assert.ok(result.unresolvedFields?.includes("language"));
    assert.ok(result.remainingQuestions?.includes("English language is not confirmed in item specifics."));
    assert.deepEqual(result.resolvedQuestions?.map(answer => answer.field), ["finish"]);
});

test("answered identity questions never dismiss seller or special-printing concerns", () => {
    const cases: Array<[Partial<ListingDetails>, RegExp]> = [
        [{ seller: { username: "fixture", feedbackPercentage: 0, feedbackScore: 0 } }, /below 95/],
        [{ title: details.title + " stamped" }, /special printing/],
        [{ availability: "UNKNOWN" }, /Availability/],
    ];
    for (const [override, expected] of cases) {
        const result = reconcileListingReading(reading(), { ...details, ...override }, criteria, photos, at);
        assert.equal(result.eligibleForComparison, expected.source.includes("condition") || expected.source.includes("damage"));
        assert.ok(result.remainingQuestions?.some(question => expected.test(question)));
        assert.ok(result.resolvedQuestions?.some(answer => answer.field === "language"));
        assert.ok(result.resolvedQuestions?.some(answer => answer.field === "finish"));
    }
});

test("photo issues and conflicting field evidence cannot answer away the same orange question", () => {
    const confused = reconcileListingReading({ ...reading(), observations: [...reading().observations, photo("language", "Japanese")] }, details, criteria, photos, at);
    assert.equal(confused.verdict, "conflicting-evidence");
    assert.equal(confused.eligibleForComparison, false);
    assert.equal(confused.resolvedQuestions?.some(answer => answer.field === "language"), false);
    assert.ok(confused.remainingQuestions?.includes("English language is not confirmed in item specifics."));
    const multiple = reconcileListingReading({ ...reading(), issues: ["multiple-cards"] }, details, criteria, photos, at);
    assert.equal(multiple.resolvedQuestions?.some(answer => answer.field === "language"), false);
    assert.ok(multiple.remainingQuestions?.some(question => /more than one card/.test(question)));
});

test("fresh total and captured destination gate comparison eligibility without stale quote fallback", () => {
    const budget = parseCardSearch({ ...criteria, minPrice: 20, maxPrice: 40 });
    const inRange = reconcileListingReading(reading(), { ...details, shippingDestination: "10001" }, budget, photos, at, "10001");
    assert.equal(inRange.eligibleForComparison, true); assert.equal(inRange.refreshedTerms?.total, 29);
    const above = reconcileListingReading(reading(), { ...details, price: 45 }, budget, photos, at);
    assert.equal(above.eligibleForComparison, false); assert.equal(above.refreshedTerms?.total, 49);
    assert.ok(above.remainingQuestions?.some(question => /outside your selected price range/.test(question)));
    const changedDestination = reconcileListingReading(reading(), { ...details, shippingDestination: "60601" }, budget, photos, at, "10001");
    assert.equal(changedDestination.eligibleForComparison, false); assert.equal(changedDestination.refreshedTerms?.shipping, null); assert.equal(changedDestination.refreshedTerms?.total, null);
    assert.ok(changedDestination.remainingQuestions?.some(question => /Delivery cost/.test(question)));
    for (const shipping of [null, NaN, -1, 1e100]) {
        const unknown = reconcileListingReading(reading(), { ...details, shipping }, budget, photos, at);
        assert.equal(unknown.eligibleForComparison, false); assert.equal(unknown.refreshedTerms?.total, null);
    }
    const overlargePrice = reconcileListingReading(reading(), { ...details, price: 1e100 }, budget, photos, at);
    assert.equal(overlargePrice.eligibleForComparison, false); assert.equal(overlargePrice.refreshedTerms?.price, null);
});

test("legacy paid reading retains Graded No and title evidence but cannot skip the new visual release gate", () => {
    const liveDetails = { ...details, condition: "Used", aspects: { ...details.aspects, Graded: "No" },
        title: "Mewtwo 10/102 HOLO Rare Base Set Unlimited Edition Pokemon Card 1999 WOTC USED" };
    const specific = (field: IdentityField, value: string, evidence: string) => ({ field, value, evidence, source: "item-specifics" as const, photoIndex: null });
    const saved = { observations: [photo("name", "Mewtwo"), photo("number", "10/102"), specific("set", "Base Set", 'Set: "Base Set"'),
        { ...photo("language", "English"), evidence: 'Attack text: "Does 10 damage plus 10 more" / "During your opponent\'s next turn"' },
        photo("finish", "holo"), specific("year", "1999", 'Year Manufactured: "1999"'), specific("name", "Mewtwo", 'Card Name: "Mewtwo"'),
        specific("grader", "ungraded", 'Graded: "No"')], issues: ["stock-photo"] as const, unreadableFields: ["edition", "grade"] };
    const result = reconcileListingReading(validateListingReading(saved, liveDetails, 1), liveDetails, criteria, photos, at);
    assert.equal(result.verdict, "unclear"); assert.equal(result.eligibleForComparison, false);
    assert.equal(result.printingStatus, "unresolved");
    assert.equal(result.unresolvedFields?.includes("edition"), false);
    assert.ok(result.observations.some(row => row.field === "edition" && row.source === "title" && row.value === "unlimited"));
    assert.ok(result.resolvedQuestions?.some(answer => answer.field === "language" && answer.source === "photo"));
    assert.ok(result.resolvedQuestions?.some(answer => answer.field === "finish"));
    assert.ok(result.remainingQuestions?.some(question => /stock image/.test(question)));
    const extracted = { observations: [], issues: [] };
    const titleOnly = reconcileListingReading(extracted, liveDetails, criteria, photos, at);
    for (const field of ["edition", "finish", "number", "year"]) assert.ok(titleOnly.observations.some(row => row.field === field && row.source === "title"));
});

test("grading citation aliases are restricted to the matching real seller field", () => {
    const specific = (field: IdentityField, value: string, evidence: string) => ({ field, value, evidence, source: "item-specifics" as const, photoIndex: null });
    const source = { ...details, aspects: { ...details.aspects, Autographed: "No", Graded: "Yes", Grade: "9 Mint", "Professional Grader": "Professional Sports Authenticator" } };
    const wrap = (observation: ReturnType<typeof specific>) => ({ observations: [observation], issues: [], unreadableFields: ["name", "number", "set", "language", "finish", "edition", "year", "grader", "grade"].filter(field => field !== observation.field) });
    const unrelated = validateListingReading(wrap(specific("grader", "ungraded", "Autographed: No")), source, 1);
    assert.equal(unrelated.observations.length, 0); assert.ok(unrelated.unreadableFields?.includes("grader"));
    for (const bad of [specific("grader", "ungraded", "Graded: Yes"), specific("grade", "10", "Grade: 9 Mint")])
        assert.throws(() => validateListingReading(wrap(bad), source, 1), /usable evidence/);
    assert.doesNotThrow(() => validateListingReading(wrap(specific("grader", "PSA", "Professional Grader: Professional Sports Authenticator")), source, 1));
    assert.doesNotThrow(() => validateListingReading(wrap(specific("grade", "9", "Grade: 9 Mint")), source, 1));
});

test("seller-text reading survives a redundant unreadable flag without losing photo caveats", () => {
    // Based on 336901170000: isolate the redundant Graded: No flag from its
    // back-only finish claim, which the dedicated guard now rejects separately.
    const liveDetails = { ...details, id: "v1|336901170000|0",
        title: "Pokemon Mewtwo 10/102 Holo Rare Base Set Unlimited Pokemon Heavily Played J",
        cardCondition: "Heavily played (Poor)", price: 20, shipping: 0,
        aspects: { ...details.aspects, Set: "Base Set Unlimited", Language: "English", Finish: "Holo", Graded: "No" } };
    const specific = (field: IdentityField, value: string, evidence: string) => ({ field, value, evidence, source: "item-specifics" as const, photoIndex: null });
    const saved = { observations: [
        specific("name", "Mewtwo", 'Card Name: "Mewtwo"'),
        specific("number", "10/102", 'Card Number: "10/102"'),
        specific("set", "Base Set Unlimited", 'Set: "Base Set Unlimited"'),
        specific("language", "English", 'Language: "English"'),
        specific("finish", "holo", 'Finish: "Holo"'),
        specific("year", "1999", 'Year Manufactured: "1999"'),
        specific("grader", "ungraded", 'Graded: "No"'),
        { ...photo("name", "Mewtwo"), evidence: 'Top name reads "Mewtwo"; Basic Pokémon card front visible.' },
        { ...photo("number", "10/102"), evidence: 'Bottom right collector number reads "10/102".' },
        { ...photo("language", "English"), evidence: 'Readable English text: "Psychic Does 10 damage plus 10 more damage" and "Barrier".' },
    ], issues: ["multiple-cards", "stock-photo"], unreadableFields: ["edition", "grader", "grade"] };
    const before = JSON.stringify(saved);
    const validated = validateListingReading(saved, liveDetails, 3);
    assert.deepEqual(validated.unreadableFields, ["edition", "grade"]);
    assert.equal(validated.observations.length, saved.observations.length);
    assert.equal(JSON.stringify(saved), before, "the accepted cached response must not be mutated");
    const result = reconcileListingReading(validated, liveDetails, { ...criteria, condition: "any", minPrice: 20, maxPrice: 40 }, photos, at);
    assert.equal(result.eligibleForComparison, false);
    assert.equal(result.unresolvedFields?.includes("set"), false);
    assert.equal(result.unresolvedFields?.includes("edition"), false);
    assert.ok(result.warnings.some(question => /more than one card/.test(question)));
    assert.ok(result.warnings.some(question => /stock image/.test(question)));

    const forged = structuredClone(saved);
    forged.observations.find(item => item.field === "grader")!.evidence = "Autographed: No";
    const discarded = validateListingReading(forged, { ...liveDetails, aspects: { ...liveDetails.aspects, Autographed: "No" } }, 3);
    assert.equal(discarded.observations.some(item => item.field === "grader"), false);
    assert.ok(discarded.unreadableFields?.includes("grader"));
    assert.throws(() => validateListingReading({ ...saved, unreadableFields: [...saved.unreadableFields, "language"] }, liveDetails, 3), /usable evidence/);
});

test("unreadable grader absence placeholders do not discard usable paid photo findings", () => {
    const absent = (field: "grader" | "grade") => ({ field, value: "none", source: "item-specifics" as const, photoIndex: null,
        evidence: field === "grader" ? "No grading company or slab label provided." : "No visible certified grade listed." });
    const saved = { ...reading(), observations: [...reading().observations, absent("grader"), absent("grade")] };
    const original = JSON.stringify(saved);
    const valid = validateListingReading(saved, details, 1);
    assert.deepEqual(valid.unreadableFields, ["set", "year", "grader", "grade"]);
    assert.equal(valid.observations.some(item => item.value === "none"), false);
    assert.equal(JSON.stringify(saved), original);
    assert.equal(reconcileListingReading(valid, details, criteria, photos, at).verdict, "likely-match", "real seller Ungraded evidence remains usable");
    const noSellerGrade = { ...details, condition: "Used" };
    const unsupported = reconcileListingReading(valid, noSellerGrade, criteria, photos, at);
    assert.equal(unsupported.eligibleForComparison, false, "discarded absence never establishes ungraded status");
    assert.ok(unsupported.unresolvedFields?.includes("grader"));
    const inventedPositive = { ...saved, observations: [...reading().observations, { ...absent("grader"), value: "PSA" }] };
    assert.throws(() => validateListingReading(inventedPositive, details, 1), /usable evidence/);
});

test("accepted deep-review JSON citations and verified Graded No alias survive without trusting generic-back language", () => {
    // Regression shape from the retained 206466619145 deep response. Its
    // numerical estimate remains null; parsing never creates a replacement grade.
    const source = { ...details, title: "Blastoise 2/102 Holo Rare Base Set Unlimited Pokemon Near Mint", aspects: {
        "Card Name": "Blastoise", "Card Number": "2/102", Set: "Base Set Unlimited", Language: "English", Finish: "Holo", "Year Manufactured": "1999", Graded: "No",
    } };
    const output = { observations: [
        title("name", "Blastoise", '"Blastoise 2/102 Holo Rare Base Set Unlimited Pokemon Near Mint"'),
        title("number", "2/102", '"Blastoise 2/102 Holo Rare Base Set Unlimited Pokemon Near Mint"'),
        title("set", "Base Set Unlimited", '"Base Set Unlimited"'),
        ...(["language", "finish", "year", "grader"] as const).map((field, index) => ({ field,
            value: ["English", "holo", "1999", "none"][index]!, source: "item-specifics" as const, photoIndex: null,
            evidence: ['"Language":"English"', '"Finish":"Holo"', '"Year Manufactured":"1999"', '"Graded":"No"'][index]!,
        })),
        photo("name", "Blastoise"), photo("number", "2/102"),
        { ...photo("language", "English"), evidence: 'Readable English text: "Pokémon Power: Rain Dance" and "Hydro Pump"' },
        { ...photo("name", "Pokémon"), photoIndex: 2, evidence: "Back shows standard Pokémon card back logo and Poké Ball" },
        { ...photo("language", "English"), photoIndex: 2, evidence: "Standard English Pokémon back text/logo layout visible" },
        { field: "grader", value: "none", source: "item-specifics", photoIndex: null, evidence: '"Graded":"No"' },
    ], issues: [], unreadableFields: ["edition", "grade"] };
    const retained = JSON.stringify(output);
    const parsed = validateListingReading(output, source, 2);
    assert.ok(parsed.observations.some(item => item.field === "grader" && item.value === "raw"));
    assert.equal(parsed.observations.some(item => item.photoIndex === 2), false);
    assert.ok(parsed.observations.some(item => item.field === "language" && item.photoIndex === 1));
    assert.equal(JSON.stringify(output), retained, "canonicalization leaves accepted provider output intact");
    for (const aspects of [{ ...source.aspects, Graded: "Yes" }, { ...source.aspects, Graded: "Yes", Autographed: "No" }])
        assert.throws(() => validateListingReading(output, { ...source, aspects }, 2), /usable evidence/);
    const forged = structuredClone(output);
    forged.observations.filter(item => item.field === "grader").forEach(item => { item.evidence = '"Autographed":"No"'; });
    assert.throws(() => validateListingReading(forged, { ...source, aspects: { ...source.aspects, Autographed: "No" } }, 2), /usable evidence/);
});

test("accepted raw-status absence descriptions are discarded without losing real photo condition or manufacturing proof of raw", () => {
    // Exact rejected observation text from accepted v4 listing 257872149031.
    const absent = [
        { field: "grader" as const, value: "ungraded", source: "item-specifics" as const, photoIndex: null, evidence: "No grader listed; raw card listing." },
        { field: "grade" as const, value: "ungraded", source: "item-specifics" as const, photoIndex: null, evidence: "No numeric grade or slab label provided." },
    ];
    const raw = { ...reading(), observations: [...reading().observations, ...absent], unreadableFields: ["set", "year"] };
    const before = JSON.stringify(raw);
    const parsed = validateListingReading(raw, details, 1);
    assert.equal(JSON.stringify(raw), before);
    assert.ok(parsed.unreadableFields?.includes("grader")); assert.ok(parsed.unreadableFields?.includes("grade"));
    assert.equal(parsed.observations.some(item => item.value === "ungraded"), false);
    assert.equal(reconcileListingReading(parsed, details, criteria, photos, at).eligibleForComparison, true, "actual server Ungraded status establishes raw independently");
    assert.equal(reconcileListingReading(parsed, { ...details, condition: "Used" }, criteria, photos, at).eligibleForComparison, false,
        "discarded absence wording cannot supply missing grading status");
    const forgedPositive = { ...raw, observations: [...reading().observations, { ...absent[0]!, value: "PSA" }] };
    assert.throws(() => validateListingReading(forgedPositive, details, 1), /usable evidence/);
});

test("accepted misplaced grading categories do not discard valid printing evidence or invent a slab grade", () => {
    const source = { ...details, aspects: { ...details.aspects, Autographed: "No", "Card Condition": "Lightly played (Excellent)" } };
    const saved = { ...reading(), observations: [...reading().observations,
        { field: "grader", value: "ungraded", source: "item-specifics", photoIndex: null, evidence: 'Autographed: "No"' },
        { field: "grade", value: "LP", source: "item-specifics", photoIndex: null, evidence: 'Card Condition: "Lightly played (Excellent)"' },
    ], unreadableFields: ["set", "year"] };
    const before = JSON.stringify(saved), result = validateListingReading(saved, source, 1);
    assert.equal(JSON.stringify(saved), before);
    assert.equal(result.observations.some(item => ["grade", "grader"].includes(item.field)), false);
    assert.ok(result.unreadableFields?.includes("grade")); assert.ok(result.unreadableFields?.includes("grader"));
    assert.equal(result.printingAssessment?.release, "original-base-set");
    assert.ok(result.observations.some(item => item.field === "name" && item.source === "photo"));
});

test("unsupported back-name and uncertain absent-stamp inferences cannot erase a visible reprint conflict", () => {
    const saved = { ...reading(), observations: [
        ...reading().observations.filter(item => item.field !== "edition"),
        { ...photo("name", "Mewtwo"), photoIndex: 2, evidence: "Pokémon back design visible" },
        { ...photo("edition", "unlimited"), evidence: "No first-edition stamp visible; card shows unlimited-style Base Set front" },
        { field: "grader", value: "ungraded", source: "item-specifics", photoIndex: null, evidence: "Card Condition only; no grader listed" },
        { field: "grade", value: "ungraded", source: "item-specifics", photoIndex: null, evidence: "Card Condition only; no numeric grade listed" },
    ], unreadableFields: ["edition", "set", "year", "grader", "grade"], printingAssessment: {
        ...originalPrinting(), release: "other", observations: originalPrinting().observations.map(item => item.feature === "anniversary-mark"
            ? { ...item, value: "present", evidence: "A yellow Pikachu-head logo with red 2 and 5 is visible." } : item),
    } };
    const result = validateListingReading(saved, details, 2);
    assert.equal(result.observations.some(item => item.photoIndex === 2), false);
    assert.equal(result.observations.some(item => item.field === "edition"), false);
    const reconciled = reconcileListingReading(result, details, criteria, [...photos, { index: 2, url: details.images[0]! }], at);
    assert.equal(reconciled.verdict, "conflicting-evidence"); assert.equal(reconciled.printingStatus, "conflicting");
    assert.equal(reconciled.eligibleForComparison, false);
});

test("Base Set printing suffixes match the set while preserving explicit edition evidence", () => {
    const readingWithoutEdition = { ...reading(), observations: reading().observations.filter(item => item.field !== "edition") };
    const unlimitedDetails = { ...details, title: "1999 Mewtwo 10/102 Holo", aspects: { ...details.aspects, Set: "Base Set Unlimited" } };
    const unlimited = reconcileListingReading(readingWithoutEdition, unlimitedDetails, criteria, photos, at);
    assert.equal(unlimited.verdict, "likely-match");
    assert.equal(unlimited.eligibleForComparison, true);
    assert.ok(unlimited.observations.some(row => row.field === "set" && row.value === "Base Set Unlimited" && row.relation === "supports"));
    assert.ok(unlimited.observations.some(row => row.field === "edition" && row.source === "item-specifics" && row.value === "unlimited" && row.evidence === "Set: Base Set Unlimited"));

    for (const set of ["Base Set Shadowless", "Base Set First Edition", "Base Set 1st Edition"]) {
        const result = reconcileListingReading(readingWithoutEdition, { ...unlimitedDetails, aspects: { ...details.aspects, Set: set } }, criteria, photos, at);
        assert.equal(result.verdict, "likely-match", set);
        assert.equal(result.eligibleForComparison, true, set);
        assert.ok(result.observations.some(row => row.field === "edition" && row.source === "item-specifics" && row.supersededByPhoto), set);
    }
    const contradictoryPhoto = { ...readingWithoutEdition, observations: [...readingWithoutEdition.observations, photo("edition", "shadowless")] };
    const conflict = reconcileListingReading(contradictoryPhoto, unlimitedDetails, { ...criteria, edition: "shadowless" }, photos, at);
    assert.notEqual(conflict.verdict, "likely-match", "a shadow-only edition reading never confirms the copy");
    assert.equal(conflict.eligibleForComparison, false);
    const otherSet = reconcileListingReading(readingWithoutEdition, { ...unlimitedDetails, aspects: { ...details.aspects, Set: "Base Set 2 Unlimited" } }, criteria, photos, at);
    assert.equal(otherSet.verdict, "likely-match");
    assert.ok(otherSet.resolvedIdentity?.find(item => item.field === "set")?.sellerCorrections.length);
});

test("raw Base Set uses legible copyright over a missed shadow and holds an unreadable edition for another look", () => {
    const offer = { ...details, title: "Mewtwo 10/102 Base Set Holo", aspects: { Set: "Base Set" } };
    const read = (copyright: string, wanted: "unlimited" | "shadowless") => {
        const first = reading();
        const assessment = first.printingAssessment;
        assessment.edition = "shadowless";
        assessment.confidence = "medium";
        Object.assign(assessment.observations.find(f => f.feature === "artwork-shadow")!, { value: "absent", evidence: "Frame shadow not visible." });
        assessment.observations.find(f => f.feature === "copyright-line")!.evidence = copyright;
        first.observations = [...first.observations.filter(o => o.field !== "edition"),
            { ...photo("edition", "shadowless"), evidence: "No stamp; frame shadow not visible." }];
        return reconcileListingReading(first, offer, { ...criteria, edition: wanted }, photos, at);
    };
    assert.equal(read("©1995, 96, 98 Nintendo. ©1999 Wizards.", "unlimited").verdict, "likely-match");
    assert.equal(read("©1995, 96, 98, 99 Nintendo. ©1999 Wizards.", "unlimited").verdict, "conflicting-evidence");
    for (const wanted of ["unlimited", "shadowless"] as const) {
        const unclear = read("©1995, 96, 99 Nintendo. ©1999 Wizards.", wanted);
        assert.equal(unclear.verdict, "unclear");
        assert.equal(unclear.resolvedIdentity?.some(o => o.field === "edition"), false);
    }
});

test("stock-photo caveat permits seller-offer comparison only with all other checks satisfied", () => {
    const stock = reconcileListingReading({ ...reading(), issues: ["stock-photo"] }, details, criteria, photos, at);
    assert.equal(stock.eligibleForComparison, true); assert.equal(stock.verdict, "likely-match");
    assert.ok(stock.warnings.some(question => /stock image/.test(question)));
    for (const issue of ["multiple-cards", "special-printing"] as const) {
        const blocked = reconcileListingReading({ ...reading(), issues: ["stock-photo", issue] }, details, criteria, photos, at);
        assert.equal(blocked.eligibleForComparison, false); assert.equal(blocked.verdict, "unclear");
        assert.ok(blocked.warnings.some(question => /stock image/.test(question)));
    }
    const unknownCondition = reconcileListingReading({ ...reading(), issues: ["stock-photo"] }, { ...details, cardCondition: null }, criteria, photos, at);
    assert.equal(unknownCondition.eligibleForComparison, true);
});

test("seller condition wording never adds questions or blocks an exact current offer", () => {
    const any = { ...criteria, condition: "any" as const };
    const worn = { ...details, cardCondition: null, conditionNotes: ["The card has a crease"] };
    const result = reconcileListingReading(reading(), worn, any, photos, at);
    assert.equal(result.verdict, "likely-match");
    assert.equal(result.eligibleForComparison, true);
    assert.doesNotMatch(result.remainingQuestions!.join(" "), /condition|damage/i, "condition comes only from the photos");
    for (const condition of ["near-mint", "lightly-played"] as const) {
        assert.equal(reconcileListingReading(reading(), worn, { ...criteria, condition }, photos, at).eligibleForComparison, true);
        const stated = { ...worn, cardCondition: condition === "near-mint" ? "Near mint or better" : "Lightly played" };
        assert.equal(reconcileListingReading(reading(), stated, { ...criteria, condition }, photos, at).eligibleForComparison, true);
    }
    for (const blocked of [
        { ...worn, title: details.title + " stamped" },
        { ...worn, availability: "UNKNOWN" as const },
        { ...worn, shipping: null },
    ]) assert.equal(reconcileListingReading(reading(), blocked, any, photos, at).eligibleForComparison, false);
    assert.equal(reconcileListingReading(reading(), { ...worn, aspects: { ...details.aspects, "Card Number": "10/130" } }, any, photos, at).eligibleForComparison, true,
        "the actual printed 10/102 resolves the mistaken seller number");
    assert.equal(reconcileListingReading({ ...reading(), issues: ["multiple-cards"] }, worn, any, photos, at).eligibleForComparison, false);
});

test("Any edition permits a supported offer while retaining the seller's edition evidence", () => {
    const any = { ...criteria, edition: "any" as const };
    const result = reconcileListingReading(reading(), details, any, photos, at);
    assert.equal(result.verdict, "likely-match"); assert.equal(result.eligibleForComparison, true);
    assert.ok(result.observations.some(row => row.field === "edition" && row.value === "unlimited" && row.relation === "unrequested"));
    assert.ok(!result.remainingQuestions!.some(question => /Choose the printing/.test(question)));
    const unknown = { ...details, title: details.title.replace("Unlimited ", "") };
    const withoutEdition = { ...reading(), observations: reading().observations.filter(row => row.field !== "edition"),
        printingAssessment: { ...originalPrinting(), edition: null, observations: originalPrinting().observations.filter(item => !["edition-stamp", "artwork-shadow"].includes(item.feature)) } };
    assert.equal(reconcileListingReading(withoutEdition, unknown, any, photos, at).eligibleForComparison, false);
    for (const edition of ["unlimited", "first-edition", "shadowless"] as const) {
        assert.equal(reconcileListingReading(withoutEdition, unknown, { ...criteria, edition }, photos, at).eligibleForComparison, false);
    }
});

test("Any edition does not dismiss conflicting evidence or seller and delivery concerns", () => {
    const any = { ...criteria, edition: "any" as const };
    const conflict = reconcileListingReading({ ...reading(), observations: [...reading().observations, photo("edition", "first-edition")] }, details, any, photos, at);
    assert.equal(conflict.verdict, "conflicting-evidence"); assert.equal(conflict.eligibleForComparison, false);
    for (const blocked of [
        { ...details, title: details.title + " stamped" }, { ...details, shipping: null },
        { ...details, availability: "UNKNOWN" as const },
        { ...details, seller: { username: "fixture", feedbackPercentage: 90, feedbackScore: 100 } },
    ]) assert.equal(reconcileListingReading(reading(), blocked, any, photos, at).eligibleForComparison, false);
    assert.equal(reconcileListingReading(reading(), { ...details, aspects: { ...details.aspects, "Card Number": "10/130" } }, any, photos, at).eligibleForComparison, true);
    const firstEdition = { ...details, title: details.title.replace("Unlimited", "1st Edition") };
    const firstReading = { ...reading(), observations: reading().observations.map(row => row.field === "edition" ? title("edition", "first-edition", "1st Edition") : row),
        printingAssessment: { ...originalPrinting(), edition: "first-edition" as const, observations: originalPrinting().observations.map(item =>
            item.feature === "edition-stamp" ? { ...item, value: "present" as const, evidence: "A clear first-edition stamp is visible." } : item) } };
    assert.equal(reconcileListingReading(firstReading, firstEdition, any, photos, at).eligibleForComparison, true);
    assert.equal(reconcileListingReading(firstReading, firstEdition, criteria, photos, at).eligibleForComparison, false);
});

test("the requested known reprint resolves its generic special-printing flag without clearing unrelated concerns", () => {
    const target = parseCardSearch({ name: "Charizard", number: "4/102", set: "Celebrations", year: 2021, edition: "any", finish: "holo", condition: "any" });
    const seller = { ...details, title: "Charizard 4/102 Celebrations Holo 1999", aspects: { "Card Name": "Charizard", "Card Number": "4/102", Set: "Base Set", "Year Manufactured": "1999" } };
    const observed = { observations: [photo("name", "Charizard"), photo("number", "4/102"), photo("language", "English"), photo("finish", "holo")],
        issues: ["special-printing"] as const, printingAssessment: { ...originalPrinting(), release: "celebrations" as const, edition: null,
            observations: originalPrinting().observations.map(item => item.feature === "anniversary-mark" ? { ...item, value: "present" as const, evidence: "Clearly visible yellow Pikachu 25 logo." } : item) } };
    const review = reconcileListingReading({ ...observed, issues: [...observed.issues] }, seller, target, photos, at);
    assert.equal(review.printingStatus, "supported"); assert.equal(review.verdict, "likely-match"); assert.equal(review.eligibleForComparison, true);
    assert.deepEqual(review.unresolvedFields, []); assert.equal(review.resolvedIdentity?.find(item => item.field === "set")?.value, "Celebrations");
    assert.equal(review.resolvedIdentity?.find(item => item.field === "year")?.value, "2021");
    for (const title of [seller.title + " stamped", seller.title + " autograph", seller.title + " proxy"]) {
        const blocked = reconcileListingReading({ ...observed, issues: [...observed.issues] }, { ...seller, title }, target, photos, at);
        assert.equal(blocked.eligibleForComparison, false, title);
    }
    const wrongRelease = reconcileListingReading({ ...observed, issues: [...observed.issues] }, seller, { ...target, set: "Base Set", year: 1999 }, photos, at);
    assert.equal(wrongRelease.printingStatus, "conflicting"); assert.equal(wrongRelease.eligibleForComparison, false);
});


test("saved extraction accepts its validated name/number expansion without relaxing provider limits", () => {
    const base = reading();
    const raw = { ...base, observations: Array.from({ length: 16 }, (_, i) => base.observations[i % base.observations.length]!),
        photoIdentity: { name: { value: "Mewtwo", photoIndex: 1, evidence: "Name reads Mewtwo" }, number: { value: "10/102", photoIndex: 1, evidence: "Number reads 10/102" } } };
    const accepted = validateListingReading(raw, details, 1, true);
    assert.equal(accepted.observations.length, 18);
    assert.throws(() => validateListingReading(accepted, details, 1, true), ListingReviewError);
    const reused = validateListingReading(accepted, details, 1, true, true);
    assert.deepEqual(reused, accepted);
    assert.throws(() => validateListingReading({ ...accepted, observations: [...accepted.observations, photo("name", "Mewtwo")] }, details, 1, true, true), ListingReviewError);
    assert.throws(() => validateListingReading({ ...accepted, observations: accepted.observations.map((item, i) => i === 0 ? { ...item, source: "photo", photoIndex: 9 } : item) }, details, 1, true, true), ListingReviewError);
});


test("a generic blurry-photo warning cannot veto otherwise established identity", () => {
    const report = reconcileListingReading({ ...reading(), issues: ["unclear-photos"] }, details, criteria, photos, at);
    assert.equal(report.verdict, "likely-match");
    assert.equal(report.eligibleForComparison, true);
    const unresolved = reconcileListingReading({ observations: [], issues: ["unclear-photos"] }, details, criteria, photos, at);
    assert.equal(unresolved.eligibleForComparison, false);
});


test("photographed raw holder overrides contradictory PSA metadata and retains the discrepancy", () => {
    const source = { ...details, aspects: { ...details.aspects, "Professional Grader": "PSA", Grade: "8" } };
    const observed = { ...reading(), unreadableFields: ["set", "year", "grade"] as IdentityField[], observations: [...reading().observations,
        { ...photo("grader", "raw"), evidence: "Raw card inside an ordinary top loader, without a certified slab." }] };
    const result = reconcileListingReading(validateListingReading(observed, source, 1), source, criteria, photos, at);
    assert.equal(result.eligibleForComparison, true);
    assert.ok(result.resolvedIdentity?.find(item => item.field === "grader")?.sellerCorrections.some(note => note.includes("PSA")));
    assert.ok(result.observations.some(item => item.field === "grader" && item.source === "item-specifics" && item.supersededByPhoto));
});

test("a photographed slab overrides Ungraded metadata and cannot qualify for raw", () => {
    const observed = { ...reading(), unreadableFields: ["set", "year"] as IdentityField[], observations: [...reading().observations,
        photo("grader", "PSA"), photo("grade", "8")] };
    const result = reconcileListingReading(validateListingReading(observed, details, 1), details, criteria, photos, at);
    assert.equal(result.eligibleForComparison, false);
    assert.equal(result.verdict, "conflicting-evidence");
});

test("an ungraded first look and full check read the search result; only the finalist re-grade reads the listing", async () => {
    const fromSearch: (boolean | undefined)[] = [];
    const review = createListingReviewer({ ready: async () => {}, now: () => new Date(at),
        details: async (_id, _signal, search) => { fromSearch.push(search); return details; },
        images: async urls => [{ url: urls[0]!, dataUrl: "data:image/jpeg;base64,fixture" }], read: async () => reading() });
    await review(input);
    await review({ ...input, mode: "deep" }).catch(() => {});
    await review({ ...input, mode: "verify" }).catch(() => {});
    assert.deepEqual(fromSearch, [true, true, false]);
});

test("search result summaries stand in for listing details for an hour", async () => {
    const { rememberSearchSummaries, searchSummaryDetails } = await import("../../server/ebay/listings.ts");
    await rememberSearchSummaries([{ itemId: "v1|123456789012|0", title: "Venusaur 15/102 Base Set", itemWebUrl: "https://www.ebay.com/itm/123456789012",
        image: { imageUrl: "https://i.ebayimg.com/images/g/abc/s-l1600.jpg" }, price: { value: "50.00", currency: "USD" }, buyingOptions: ["FIXED_PRICE"],
        seller: { username: "fixture", feedbackPercentage: "99.0", feedbackScore: 10 } }, { itemId: "v1|1|0" }]);
    const summary = await searchSummaryDetails("v1|123456789012|0");
    assert.equal(summary?.fromSearchSummary, true);
    assert.equal(summary?.availability, "ACTIVE");
    assert.equal(summary?.images.length, 1);
    assert.equal(await searchSummaryDetails("v1|1|0"), null, "a summary without a photo cannot authorize a raw review");
});

test("a search result with seller gallery photos but no main image remains reviewable", async () => {
    const { rememberSearchSummaries, searchSummaryDetails } = await import("../../server/ebay/listings.ts");
    const itemId = "v1|123456789013|0";
    await rememberSearchSummaries([{ itemId, title: "Fixture card", itemWebUrl: "https://www.ebay.com/itm/123456789013",
        additionalImages: [{ imageUrl: "https://i.ebayimg.com/images/g/gallery/s-l1600.jpg" }],
        price: { value: "50.00", currency: "USD" }, buyingOptions: ["FIXED_PRICE"] }]);
    const summary = await searchSummaryDetails(itemId);
    assert.equal(summary?.fromSearchSummary, true);
    assert.equal(summary?.images.length, 1);
});

test("a raw review without its held page does not dispatch an eBay read or AI check", async t => {
    let requests = 0, reads = 0;
    t.mock.method(globalThis, "fetch", async () => { requests++; throw new Error("unexpected provider request"); });
    const review = createListingReviewer({ ready: async () => {}, read: async () => { reads++; return reading(); } });
    await assert.rejects(review({ ...input, listingId: "v1|199999999999|0" }), /saved search evidence is unavailable/);
    assert.equal(requests, 0);
    assert.equal(reads, 0);
});

test("a raw copy's first look uses 500px photos and its full condition check uses the largest available", async () => {
    const renditions: unknown[] = [];
    const review = createListingReviewer({ ready: async () => {}, now: () => new Date(at), details: async () => details,
        images: async (urls, _signal, options) => { renditions.push(options?.rendition); return urls.map(url => ({ url, dataUrl: "data:image/jpeg;base64,fixture" })); },
        read: async () => reading() });
    await review(input);
    await review({ ...input, mode: "deep" }).catch(() => {});
    assert.equal(renditions[0], 500);
    assert.ok(renditions.slice(1).length && renditions.slice(1).every(value => value === undefined));
});

test("Pixel raw checks keep front evidence when an unreadable grade has only a blank or explicit absence", () => {
    for (const [value, evidence, photoIndex] of [
        ["", "", null], ["No numeric grade shown", "No grading label visible", 1],
        ["unreadable", "No graded-card label visible", 1]
    ]) {
        const item = { field: "grade", source: "photo", photoIndex, value, evidence };
        const input = { ...reading(), observations: [...reading().observations, item] };
        const kept = validateListingReading(input, details, 1, true);
        assert.ok(kept.observations.some(x => x.field === "number" && x.value === "10/102"));
        assert.ok(kept.unreadableFields?.includes("grade"));
        assert.ok(!kept.observations.some(x => x.field === "grade"));
        for (const bad of [{ value: "8", evidence: "Label reads 8" }, { evidence: "PSA 8" }, {photoIndex: 2}]) {
            assert.throws(() => validateListingReading({ ...input, observations: [...reading().observations, { ...item, ...bad }] }, details, 1, true), ListingReviewError);
        }
    }
});

test("Neo Genesis keeps cited printing evidence when the Base Set shadow test is inapplicable", () => {
    const features = Object.fromEntries(originalPrinting().observations.map(({feature,...item}) => [feature,item]));
    const shadow = { value: "unreadable", photoIndices: [], evidence: "Frame shadow does not apply to Neo Genesis." };
    const check = (change = {}) => validateListingReading({ ...reading(), printingAssessment: {
        release: "other", edition: null, confidence:"medium", features: { ...features, "artwork-shadow": { ...shadow,...change } }
    } },details,1,true);
    const printing = check().printingAssessment!;
    assert.ok(printing.observations.some(x => x.feature === "front-layout" && x.value === "present"));
    assert.ok(!printing.observations.some(x => x.feature === "artwork-shadow"));
    for (const bad of [{value:"present"},{value:"absent"},{photoIndices:[2]},{evidence:""}])
        assert.throws(()=>check(bad),ListingReviewError);
});

// A raw reader can supply the visual edition-stamp feature without repeating
// that observation as a standalone "edition" field. Title claims alone cannot
// establish the printing of a two-edition card.
function rawStampReview(stamp: "present" | "absent" | "unreadable", options: {
    edition?: "first-edition" | "unlimited" | "any"; claim?: string; set?: string; photoEdition?: string;
    low?: boolean; special?: boolean; anniversary?: boolean; contradictory?: boolean; stale?: boolean;
} = {}) {
    const set = options.set ?? "Jungle";
    const target = parseCardSearch({ name: "Eevee", number: "51/64", set, finish: "non-holo", edition: options.edition ?? "first-edition" });
    const listing = { ...details, title: ("Eevee 51/64 " + set + " Non-Holo " + (options.claim ?? "")).trim(),
        aspects: { "Card Name": "Eevee", "Card Number": "51/64", Set: set, Language: "English" } };
    const field = options.photoEdition ? [photo("edition", options.photoEdition)] : [];
    const reading = validateListingReading({
        observations: [photo("name", "Eevee"), photo("number", "51/64"), photo("language", "English"), photo("set", set),
            photo("finish", "non-holo"), photo("grader", "raw"), ...field], issues: [],
        unreadableFields: ["year", "grade", ...(field.length ? [] : ["edition"])],
        printingAssessment: { release: "other", edition: options.contradictory ? "unlimited" : null,
            confidence: options.low ? "low" : "high", observations: [
                { feature: "edition-stamp", value: stamp, photoIndices: [1], evidence: "1st Edition stamp under the artwork: " + stamp },
                { feature: "variant-stamp", value: options.special ? "present" : "absent", photoIndices: [1], evidence: "Checked for event stamps." },
                { feature: "anniversary-mark", value: options.anniversary ? "present" : "absent", photoIndices: [1], evidence: "Checked for Pikachu logos." },
            ] } }, listing, 1);
    return reconcileListingReading(reading, listing, target, options.stale ? [{ ...photos[0]!, index: 2 }] : photos, at);
}

test("raw Jungle uses the cited edition stamp even when the seller omits the edition", () => {
    for (const edition of ["first-edition", "unlimited"] as const) {
        const result = rawStampReview(edition === "first-edition" ? "present" : "absent", { edition });
        assert.equal(result.eligibleForComparison, true);
        const proof = result.resolvedIdentity?.find(item => item.field === "edition");
        assert.deepEqual([proof?.value, proof?.source, proof?.photoIndices], [edition, "photo", [1]]);
    }
});

test("raw Jungle rejects 1st Edition seller claims contradicted by an unstamped front", () => {
    const result = rawStampReview("absent", { claim: "1st Edition" });
    assert.equal(result.verdict, "conflicting-evidence");
    assert.equal(result.eligibleForComparison, false);
    assert.equal(rawStampReview("present", { edition: "unlimited", claim: "Unlimited" }).eligibleForComparison, false);
});

test("weak or missing raw stamp evidence stays unresolved even with a matching seller title", () => {
    for (const options of [{}, { low: true }, { stale: true }]) {
        const result = rawStampReview(options.low || options.stale ? "present" : "unreadable", { claim: "1st Edition", ...options });
        assert.equal(result.verdict, "unclear");
        assert.equal(result.eligibleForComparison, false);
    }
    assert.equal(rawStampReview("unreadable", { edition: "any" }).eligibleForComparison, true);
    assert.equal(rawStampReview("unreadable", { set: "Single Edition Set", edition: "any" }).eligibleForComparison, true);
});

test("the raw edition stamp cannot erase another photo conflict or bypass variant and anniversary checks", () => {
    for (const options of [{ contradictory: true }, { special: true }, { anniversary: true }])
        assert.equal(rawStampReview("present", { claim: "1st Edition", ...options }).eligibleForComparison, false);
    assert.equal(rawStampReview("absent", { edition: "any", photoEdition: "first-edition" }).eligibleForComparison, false);
});
