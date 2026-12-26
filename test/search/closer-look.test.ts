import assert from "node:assert/strict";
import test from "node:test";
import { randomUUID } from "node:crypto";
import { createListingReviewer, reconcileListingReading } from "../../server/search/listing-review.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import { DEFAULT_SHIPPING_ZIP } from "../../shared/shipping-zip.ts";
import { publicListingAnalysisBody } from "../../server/ai/text.ts";
import { SearchCostLimitError } from "../../server/ai/spending.ts";
import type { ConditionAssessment, IdentityField, PrintingAssessment } from "../../shared/listing-review.ts";

// Real readings from an ungraded Chansey 3/102 search on Dec 23, 2026. Each photo showed the right card, and each copy was
// left open for a reason that had nothing to do with the card.
const at = "2026-12-24T03:36:00.000Z";
const criteria = parseCardSearch({ name: "Chansey", number: "3/102", set: "Base Set", finish: "holo", edition: "any", condition: "any" });
const listing = (title: string, id = "120000000031"): ListingDetails => ({ id: `v1|${id}|0`, title, url: `https://www.ebay.com/itm/${id}`,
    images: [1, 2].map(index => `https://i.ebayimg.com/images/g/chansey${index}/s-l1600.jpg`), price: 60, shipping: 5, shippingDestination: DEFAULT_SHIPPING_ZIP,
    buyingOption: "FIXED_PRICE", bids: 0, endTime: null, seller: { username: "fixture", feedbackPercentage: 99.9, feedbackScore: 100 },
    condition: "Ungraded", cardCondition: null, conditionNotes: [], availability: "ACTIVE", aspects: {} });
interface Row { id: string; title: string; edition: PrintingAssessment["edition"]; confidence: PrintingAssessment["confidence"]; copyright: string;
    shadow: "present" | "absent"; release?: PrintingAssessment["release"]; number?: string }
const ROWS: Row[] = [
    { id: "840203373662", title: "Chansey 3/102 Base Set Unlimited Holo", edition: "unlimited", confidence: "medium", shadow: "present",
        copyright: "Copyright line reads “©1995, 96, 98 Nintendo”." },
    { id: "820514433241", title: "Chansey 3/102 Base Set Holo", edition: "unlimited", confidence: "high", shadow: "present",
        copyright: "Bottom line reads “1995, 96, 98 Nintendo, GAMEFREAK 1999”" },
    { id: "206344191110", title: "Chansey 3/102 Base Set Holo", edition: "unlimited", confidence: "medium", shadow: "present",
        copyright: "Copyright strip reads “©1995, 96, 98 Nintendo, Creatures, GAMEFREAK.”" },
    { id: "147518770680", title: "Chansey 3/102 Base Set (Shadowless) Holo", edition: "unlimited", confidence: "medium", shadow: "present",
        copyright: "Visible line includes “©1995, 96, 98 Nintendo” and “©1999 W…”" },
    { id: "900078847240", title: "Chansey 3/102 Base Set SHADOWLESS Holo", edition: "shadowless", confidence: "medium", shadow: "absent",
        copyright: "Bottom line appears to read “©1995, 96, 98, 99 Nintendo.”" },
    { id: "237169936402", title: "Chansey 3/102 Pokémon Holo Foil Rare", edition: null, confidence: "medium", shadow: "present", release: "unknown",
        copyright: "Bottom line shows “©1995, 96, 98 Nintendo… ©1999 Wizards.”" },
    { id: "366734373534", title: "Chansey - 3/102 Base Set Holo", edition: "unlimited", confidence: "high", shadow: "present", number: "3 (denominator obscured)",
        copyright: "Bottom line reads “©1995, 96, 98 Nintendo, Creatures, GAMEFREAK. ©1999 Wizards.”" },
];
const reading = ({ edition, confidence, copyright, shadow, release = "original-base-set", number = "3/102" }: Omit<Row, "id" | "title">) => ({
    observations: ([["name", "Chansey"], ["number", number], ["finish", "holo"], ["language", "English"], ["grader", "raw"]] as [IdentityField, string][])
        .map(([field, value]) => ({ field, value, source: "photo" as const, photoIndex: 1, evidence: `Printed ${field}: ${value}` })),
    issues: [], unreadableFields: ["year", "grade"] as IdentityField[], printingAssessment: { release, edition, confidence, observations: [
        { feature: "anniversary-mark", value: "absent", photoIndices: [1], evidence: "Front artwork and border visible; no Pikachu-head anniversary logo." },
        { feature: "expansion-symbol", value: "absent", photoIndices: [1], evidence: "No expansion symbol visible; only the rarity star by 3/102." },
        { feature: "copyright-line", value: "present", photoIndices: [1], evidence: copyright },
        { feature: "edition-stamp", value: "absent", photoIndices: [1], evidence: "No 1 / EDITION stamp below the left side of the artwork." },
        { feature: "artwork-shadow", value: shadow, photoIndices: [1], evidence: `Printed frame shadow ${shadow} at the right and lower edges.` },
        { feature: "front-layout", value: "present", photoIndices: [1], evidence: "Classic Base Set front layout." },
        { feature: "variant-stamp", value: "absent", photoIndices: [1], evidence: "No added stamp visible on the artwork or text box." },
    ] } as PrintingAssessment });
const photos = [1, 2].map(index => ({ index, url: `https://i.ebayimg.com/images/g/chansey${index}/s-l1600.jpg` }));
const judge = (row: Omit<Row, "id">, target = criteria) => reconcileListingReading(reading(row), listing(row.title), target, photos, at);

test("Chanseys whose photos prove the original Base Set print are settled without the word Wizards or a whole number", () => {
    for (const row of ROWS) {
        const result = judge(row);
        assert.equal(result.verdict, "likely-match", `${row.id}: ${result.warnings.join(" ")}`);
        assert.equal(result.printingStatus, "supported", row.id);
        assert.deepEqual(result.unresolvedFields, [], row.id);
    }
});

test("the looser Base Set evidence never lets a reprint, another card or an unread number through", () => {
    const good = ROWS[0]!;
    const cases: [string, Omit<Row, "id">, ((value: ReturnType<typeof reading>) => void)?][] = [
        ["modern copyright", { ...good, copyright: "©1995, 96, 98 Nintendo ©2021 Pokémon" }],
        ["small print not read", { ...good, copyright: "Copyright line visible along lower edge; small print is indistinct." }],
        ["unknown release with half a line", { ...ROWS[5]!, copyright: "Bottom line shows ©1999 Wizards." }],
        ["anniversary logo", good, value => { value.printingAssessment.observations[0]!.value = "present"; }],
        ["Base Set 2 symbol", good, value => { Object.assign(value.printingAssessment.observations[1]!, { value: "present", evidence: "Base Set 2 symbol under the artwork." }); }],
        ["another number", { ...good, number: "9/130" }],
        ["another partial number", { ...ROWS[6]!, number: "8 (denominator obscured)" }],
        ["seller states no number", { ...ROWS[6]!, title: "Chansey Base Set Holo" }],
        ["name not photographed", ROWS[6]!, value => { value.observations = value.observations.filter(item => item.field !== "name"); }],
    ];
    for (const [name, row, change] of cases) {
        const value = reading(row); change?.(value);
        assert.notEqual(reconcileListingReading(value, listing(row.title), criteria, photos, at).verdict, "likely-match", name);
    }
});

test("a seller's 1st Edition claim loses to a photo that clearly shows no stamp", () => {
    const row = { ...ROWS[0]!, title: "Chansey 3/102 Base Set 1st Edition Holo" };
    assert.equal(judge(row).verdict, "likely-match", "any edition: an Unlimited copy, whatever the title says");
    assert.equal(judge(row, { ...criteria, edition: "first-edition" }).verdict, "conflicting-evidence", "a 1st Edition search: settled as the wrong printing, not left open");
});

const grade = (change: Partial<ConditionAssessment> = {}): ConditionAssessment => ({ condition: "moderately-played", grade: 4, cgcGrade: 4, confidence: "medium", summary: "Played copy with moderate wear.",
    coverage: { front: true, back: true, surface: true }, findings: [
        { area: "front", severity: "moderate", detail: "Fine scratches on the holo.", photoIndices: [1] },
        { area: "back", severity: "moderate", detail: "Whitening on the back edges.", photoIndices: [2] },
        { area: "corners", severity: "moderate", detail: "Corners are rounded.", photoIndices: [1, 2] },
        { area: "edges", severity: "moderate", detail: "Edges are chipped.", photoIndices: [1, 2] }], ...change });
const maybeCreased = grade({ summary: "A line near the lower center is visible, but a crease cannot be confirmed." });
const full = (row: Omit<Row, "id">, conditionAssessment: unknown = grade()) => ({ identityReading: reading(row), conditionAssessment, identityConcerns: [] });
const open = { ...ROWS[0]!, copyright: "Copyright line visible; small print is indistinct." };
interface Setup { details?: Partial<ListingDetails>; page?: { details: ListingDetails; words: string } | Error; target?: typeof criteria; proof?: Parameters<typeof createListingReviewer>[0] }
async function check(answers: unknown[], first: unknown = reading(ROWS[0]!), { details = {}, page, target = criteria, proof = {} }: Setup = {}) {
    const searchId = randomUUID();
    const asked: string[] = [], saved: unknown[] = [], prompts: any[] = [], pages: string[] = [], models: string[] = [];
    const reviewer = createListingReviewer({ ready: async () => {}, details: async () => ({ ...listing(ROWS[0]!.title), ...details }),
        images: async (urls: string[]) => urls.map(url => ({ url, dataUrl: "data:image/jpeg;base64,/9j/2Q==" })),
        page: async id => { pages.push(id); if (page instanceof Error) throw page; return page ?? null; },
        save: async (_search, _criteria, review) => review, receipt: async () => null, saveReceipt: async value => { saved.push(value.extraction); }, readSaved: async () => null,
        finishPrinting: async () => null, ...proof, now: () => new Date(at), read: async request => {
            // What is really sent: a key the request builder drops or refuses never reaches the AI.
            const sent: any = publicListingAnalysisBody(request);
            const prompt = JSON.parse(sent.input[0].content[0].text), { closerLook, analysisStage } = prompt;
            prompts.push(prompt); models.push(sent.model);
            if (analysisStage === "identity") { asked.push(closerLook ?? "first look"); return closerLook ? reading(ROWS[0]!) : first; }
            asked.push(closerLook ?? "full"); const answer = answers.shift();
            if (answer instanceof Error) throw answer;
            return answer;
        } });
    const run = (mode: "initial" | "deep") => reviewer({ listingId: listing("").id, searchId, criteria: target, mode });
    return { asked, saved, run, prompts, pages, models };
}

test("a full check that leaves the printing open looks closer once and settles it", async () => {
    const { asked, run } = await check([full(open), full(ROWS[0]!, grade({ grade: 7, condition: "lightly-played" }))]);
    const result = await run("deep");
    assert.deepEqual(asked, ["full", "printing"]);
    assert.equal(result.identityStatus, "confirmed");
    assert.equal(result.eligibleForComparison, true);
    assert.equal(result.conditionAssessment?.grade, 4, "the grade was already settled and stays");
});

test("a possible crease gets one closer look, which decides the grade", async () => {
    const { asked, run } = await check([full(ROWS[0]!, maybeCreased), full(ROWS[0]!, grade({ grade: 5, cgcGrade: 5 }))]);
    const result = await run("deep");
    assert.deepEqual(asked, ["full", "wear"]);
    assert.equal(result.conditionStatus, "complete");
    assert.equal(typeof result.conditionAssessment?.grade, "number");
});

test("a copy the closer look can't settle stays open and is never ruled out", async () => {
    const { asked, run } = await check([full(open), full(open)]);
    const result = await run("deep");
    assert.deepEqual(asked, ["full", "printing"]);
    assert.equal(result.identityTriage, "plausible");
    assert.equal(result.identityStatus, "unresolved");
    assert.equal(result.conditionAssessment?.grade, 4);
});

test("a closer look that shows another card rules the copy out on that proof", async () => {
    const { run } = await check([full(open), full({ ...ROWS[0]!, number: "9/130" })]);
    assert.equal((await run("deep")).identityTriage, "rejected");
});

test("an unusable answer is asked once more, for a first look and for a full check", async () => {
    const fullCheck = await check([{ invalid: true }, full(ROWS[0]!)]);
    assert.equal((await fullCheck.run("deep")).eligibleForComparison, true);
    assert.deepEqual(fullCheck.asked, ["full", "answer"]);
    const wear = await check([full(ROWS[0]!, { invalid: true }), full(ROWS[0]!)]);
    assert.equal((await wear.run("deep")).conditionAssessment?.grade, 4);
    assert.deepEqual(wear.asked, ["full", "answer"]);
    const firstLook = await check([], { invalid: true });
    const result = await firstLook.run("initial");
    assert.deepEqual(firstLook.asked, ["first look", "answer"]);
    assert.equal(result.analysisOutcome, "assessed");
    assert.equal(result.identityTriage, "plausible");
});

test("a settled copy buys no closer look, and a spent budget keeps the first reading", async () => {
    const settled = await check([full(ROWS[0]!)]);
    await settled.run("deep");
    assert.deepEqual(settled.asked, ["full"]);
    const spent = await check([full(ROWS[0]!, maybeCreased), new SearchCostLimitError()]);
    const result = await spent.run("deep");
    assert.equal(result.identityStatus, "confirmed");
    assert.equal(result.identityTriage, "plausible");
    assert.equal(result.conditionAssessment?.grade, null);
});

test("an open printing is checked against the seller's page and every photo the full check left out", async () => {
    const images = Array.from({ length: 13 }, (_, index) => `https://i.ebayimg.com/images/g/chansey${index + 1}/s-l1600.jpg`);
    const aspects = { "Card Number": "3/102", "Card Condition": "Near mint" };
    const { run, prompts, pages } = await check([full(open), full(ROWS[0]!)], undefined, { details: { images },
        page: { details: { ...listing(""), images, aspects }, words: "Chansey from my childhood binder" } });
    const result = await run("deep");
    assert.equal(pages.length, 1);
    assert.deepEqual(prompts[1].itemSpecifics, { "Card Number": "3/102" }, "the seller's condition never reaches the AI");
    assert.equal(prompts[1].sellerWords, "Chansey from my childhood binder");
    assert.equal(prompts[0].photoOrder.length, 10);
    assert.equal(prompts[1].photoOrder.length, 13);
    assert.equal(result.photos.length, 13);
    assert.equal(new Set(result.photos.map(photo => photo.url)).size, 13);
    assert.equal(result.eligibleForComparison, true);
    assert.equal(result.unsettled, undefined);
});

test("a seller page that can't be read, or an extra look that fails, leaves the first reading and an internal mark", async () => {
    const noPage = await check([full(open), full(ROWS[0]!)], undefined, { page: new Error("eBay is busy") });
    assert.equal((await noPage.run("deep")).eligibleForComparison, true);
    const failed = await check([full(open), new Error("no answer")]);
    const result = await failed.run("deep");
    assert.equal(result.identityTriage, "plausible");
    assert.equal(result.conditionAssessment?.grade, 4);
    assert.deepEqual(result.unsettled, { question: "printing", closerLook: true, sellerPage: false });
});

test("the seller's page can't settle a printing that the photos leave open", async () => {
    const { run } = await check([full(open), full(open)], undefined, { page: { details: { ...listing(""), aspects: { Set: "Base Set", "Card Number": "3/102", Year: "1999" } }, words: "Original 1999 Base Set" } });
    const result = await run("deep");
    assert.equal(result.eligibleForComparison, false);
    assert.deepEqual(result.unsettled, { question: "printing", closerLook: true, sellerPage: true });
});

test("a covered number is proven when the photos leave only one card, and stays open when two are possible", async () => {
    // Blastoise 4/165, December 26: eBay's "Authenticity Guarantee" print lies over the number of a $483.79 copy, and the best deal cost $856.05.
    const target = parseCardSearch({ name: "Blastoise", number: "4/165", set: "Expedition Base Set", finish: "holo", edition: "any", condition: "any" });
    const title = "Blastoise 4/165 Holo Rare Expedition Base Set 2002 WOTC Pokemon Card";
    const card = (number: string, ...finishes: string[]) => ({ name: "Blastoise", number, set: "Expedition Base Set", finishes }) as never;
    const all = [card("4/165", "holo", "reverse-holo"), card("36/165", "non-holo", "reverse-holo"), card("37/165", "non-holo", "reverse-holo")];
    const seen = (change: (value: any) => void = () => {}) => {
        const value = reading({ ...ROWS[0]!, copyright: "© 2002 Pokémon / Nintendo", release: "other", edition: null, confidence: "high" });
        value.observations = value.observations.filter(item => !["number", "finish"].includes(item.field)).map(item => item.field === "name" ? { ...item, value: "Blastoise", evidence: "Printed name: Blastoise" } : item);
        Object.assign(value.printingAssessment.observations[1]!, { value: "present", evidence: "Small circular Expedition/e-Reader set mark at the lower right." });
        value.observations.push({ field: "set", value: "Expedition Base Set", source: "title", photoIndex: null, evidence: "Expedition Base Set" } as never);
        change(value);
        return { identityReading: value, conditionAssessment: grade(), identityConcerns: [] };
    };
    const mark = (index: number, value: string, evidence?: string) => (row: any) => { Object.assign(row.printingAssessment.observations[index]!, { value, ...(evidence && { evidence }) }); };
    const outcome = async ({ change, words = title, cards = all, foil = "holo" as "holo" | "reverse-holo" | null, search = target }: { change?: (value: any) => void; words?: string; cards?: never[] | null; foil?: "holo" | "reverse-holo" | null; search?: typeof target } = {}) => {
        const looks: string[] = [];
        const { run } = await check([seen(change), seen(change)], undefined, { target: search, details: { title: words }, proof: { namesakes: async () => cards, foil: async url => { looks.push(url); return foil; } } });
        const result = await run("deep");
        return { kept: result.eligibleForComparison, looks: looks.length, result };
    };
    const { kept, looks, result } = await outcome();
    assert.deepEqual([kept, looks, result.identityStatus, result.unsettled], [true, 1, "confirmed", undefined]);
    assert.ok(!result.observations.some(item => item.field === "number" && item.source === "photo"), "the number isn't said to come from a photo");
    assert.deepEqual([(await outcome({ cards: [all[0]!], foil: null })).kept, (await outcome({ cards: [all[0]!] })).looks], [true, 0], "the only one of its name needs no foil");
    const open = { "the foil isn't seen": { foil: null }, "the foil is around the artwork": { foil: "reverse-holo" }, "two holos of that name": { cards: [...all, card("150/165", "holo")] },
        "a card whose finishes the catalog doesn't know": { cards: [...all, card("150/165")] }, "no catalog answer": { cards: null }, "the searched card isn't in the catalog's list": { cards: [all[1]!] },
        "the only holo is another card": { cards: [card("4/165", "reverse-holo"), card("36/165", "holo")] }, "a search for the reverse holo": { search: { ...target, finish: "reverse-holo" }, words: title.replace("Holo", "Reverse Holo") },
        "another number in a photo": { change: (row: any) => { row.observations.push({ field: "number", value: "36/165", source: "photo", photoIndex: 1, evidence: "Printed number: 36/165" }); } },
        "an anniversary logo not ruled out": { change: mark(0, "unreadable") }, "no set symbol": { change: mark(1, "unreadable") }, "a symbol of no named set": { change: mark(1, "present", "Small round set symbol at the lower right.") },
        "another set's symbol": { change: mark(1, "present", "Aquapolis set symbol at the lower right.") }, "no copyright line": { change: mark(2, "unreadable") },
        "unclear photos": { change: (row: any) => { row.issues.push("unclear-photos"); } }, "no number from the seller": { words: "Blastoise Holo Rare Expedition Base Set 2002" }, "another number from the seller": { words: title.replace("4/165", "36/165") } } as Record<string, Parameters<typeof outcome>[0]>;
    for (const [why, setup] of Object.entries(open)) assert.equal((await outcome(setup)).kept, false, why);
});

test("a copyright line filed as a grade is dropped without a second paid answer", async () => {
    const slip = full(ROWS[0]!);
    slip.identityReading.observations.push({ field: "grade", value: "1995, 96, 98 Nintendo", source: "photo", photoIndex: 1, evidence: "©1995, 96, 98 Nintendo ©1999 Wizards" } as never);
    const { asked, run } = await check([slip]);
    assert.equal((await run("deep")).eligibleForComparison, true);
    assert.deepEqual(asked, ["full"]);
});

// A December 23 test on real photos: the cheaper AI dropped the "99" of a Shadowless copy, then ruled out two right cards.
const shadowless = (copyright: string) => full({ ...ROWS[0]!, edition: "shadowless", confidence: "medium", shadow: "absent", copyright });
const LATE = "©1995, 96, 98 Nintendo, GAMEFREAK ©1999 Wizards", EARLY = "©1995, 96, 98, 99 Nintendo, GAMEFREAK ©1999 Wizards";

test("a Shadowless reading without its years gets one stronger reading, which settles it", async () => {
    for (const first of ["Copyright line visible; small print is indistinct.", LATE]) {
        const { asked, run, models } = await check([shadowless(first), shadowless(EARLY)]);
        const result = await run("deep");
        assert.deepEqual(asked, ["full", "years"]);
        assert.notEqual(models[1], models[0]);
        assert.equal(result.eligibleForComparison, true);
        assert.equal(result.resolvedIdentity?.find(item => item.field === "edition")?.value, "shadowless");
    }
});

test("misread years never turn an open Shadowless copy into a settled Unlimited one", async () => {
    const { run } = await check([shadowless("Copyright line visible; small print is indistinct."), shadowless(LATE)]);
    const result = await run("deep");
    assert.equal(result.eligibleForComparison, false);
    assert.equal(result.identityTriage, "plausible");
});

test("a Shadowless search keeps a copy whose years may be misread, and drops a proven Unlimited one", async () => {
    const target = { ...criteria, edition: "shadowless" as const };
    const read = await check([shadowless(LATE), shadowless(EARLY)], undefined, { target });
    assert.equal((await read.run("deep")).eligibleForComparison, true);
    const open = await check([shadowless(LATE), new Error("no answer"), new Error("no answer")], undefined, { target });
    const left = await open.run("deep");
    assert.deepEqual([left.identityTriage, left.verdict], ["plausible", "unclear"]);
    const unlimited = await check([full({ ...ROWS[0]!, copyright: LATE })], undefined, { target });
    assert.equal((await unlimited.run("deep")).identityTriage, "rejected");
});

test("only another photographed name, number or anniversary logo lets a closer look rule a copy out", async () => {
    const foil = full(ROWS[0]!); foil.identityReading.observations.find(item => item.field === "finish")!.value = "non-holo";
    const release = full(ROWS[0]!); release.identityReading.printingAssessment.release = "other";
    const concern = { ...full(ROWS[0]!), identityConcerns: [{ kind: "different-release", photoIndices: [1], evidence: "No symbol visible" }] };
    for (const answer of [foil, release, concern]) {
        const { run } = await check([full(open), answer]);
        const result = await run("deep");
        assert.equal(result.identityTriage, "plausible");
        assert.equal(result.conditionAssessment?.grade, 4);
    }
});

test("careless item specifics can't undo what the closer look settles", async () => {
    const { run } = await check([full(open), full(ROWS[0]!)], undefined, { page: { details: { ...listing(""), aspects: { Set: "Yugi", "Card Number": "9/130" } }, words: "" } });
    assert.equal((await run("deep")).eligibleForComparison, true);
});

test("a closer look that finds more wear lowers the grade", async () => {
    const { run } = await check([full(open), full(ROWS[0]!, grade({ grade: 2, cgcGrade: 2, condition: "damaged" }))]);
    assert.equal((await run("deep")).conditionAssessment?.grade, 2);
});

test("a hidden number is settled by the photographed name on a proven Base Set print", () => {
    const value = reading({ ...ROWS[0]!, copyright: LATE }), number = value.observations.find(item => item.field === "number" && item.source === "photo")!;
    number.value = "hidden by stand";
    assert.equal(reconcileListingReading(value, listing(ROWS[0]!.title), criteria, photos, at).verdict, "likely-match");
    assert.notEqual(reconcileListingReading(value, listing("Chansey Base Set Holo"), criteria, photos, at).verdict, "likely-match");
});

const stamped = (evidence: string) => {
    const value = full(ROWS[0]!), marks = value.identityReading.printingAssessment.observations;
    marks[marks.length - 1] = { feature: "variant-stamp", value: "present", photoIndices: [1], evidence };
    return value;
};
test("a stamp that alone rules a copy out is looked at again, and only a confirmed one counts", async () => {
    const badge = await check([stamped("STAFF lettering near the portrait badge."), full(ROWS[0]!)]);
    assert.equal((await badge.run("deep")).eligibleForComparison, true);
    assert.deepEqual(badge.asked, ["full", "stamp"]);
    assert.deepEqual(badge.pages, [], "no eBay call");
    const real = await check([stamped("STAFF stamp over the artwork."), stamped("The foil word STAFF is printed over the artwork.")]);
    const result = await real.run("deep");
    assert.deepEqual([result.identityTriage, result.verdict], ["rejected", "conflicting-evidence"]);
    const silent = await check([stamped("STAFF stamp over the artwork."), new Error("no answer")]);
    assert.equal((await silent.run("deep")).identityTriage, "rejected");
});
test("a stamp the seller names, or one on another card, buys no second look", async () => {
    const named = await check([stamped("PRERELEASE stamp over the artwork.")], undefined, { details: { title: "Chansey 3/102 Base Set Holo Prerelease" } });
    assert.equal((await named.run("deep")).identityTriage, "rejected");
    assert.deepEqual(named.asked, ["full"]);
    const other = stamped("STAFF stamp over the artwork.");
    other.identityReading.observations.find(item => item.field === "number")!.value = "9/130";
    const another = await check([other]);
    assert.equal((await another.run("deep")).identityTriage, "rejected");
    assert.deepEqual(another.asked, ["full"]);
});
test("a full check's warning about the seller's title doesn't rule out the photographed card", async () => {
    const mistake = { ...full(ROWS[0]!), identityConcerns: [{ kind: "different-release", photoIndices: [1], evidence: "The title names another expansion than the card in the photo." }] };
    assert.equal((await (await check([mistake])).run("deep")).eligibleForComparison, true);
    const logo = { ...mistake, identityConcerns: [{ ...mistake.identityConcerns[0]!, evidence: "The card shows a symbol from another expansion." }] };
    assert.equal((await (await check([logo])).run("deep")).identityTriage, "rejected");
});
test("a card numbered out of 165 is never the original Base Set print", () => {
    const target = parseCardSearch({ name: "Chansey", number: "3/165", set: "Expedition Base Set", finish: "holo", edition: "any", condition: "any" });
    const seen = (number: string) => reconcileListingReading(reading({ ...ROWS[6]!, number }), listing(`Chansey ${number} Expedition Holo`), target, photos, at);
    assert.notEqual(seen("3/165").printingStatus, "conflicting");
    assert.equal(seen("3").printingStatus, "conflicting");
});

test("a copy whose wear stays open after the closer look is marked for the stronger AI", async () => {
    const { run } = await check([full(ROWS[0]!, maybeCreased), full(ROWS[0]!, maybeCreased)]);
    const result = await run("deep");
    assert.deepEqual([result.gradeOpen, result.eligibleForComparison, result.conditionAssessment?.grade], [true, false, null]);
    const unpriced = await check([full(ROWS[0]!, maybeCreased), full(ROWS[0]!, maybeCreased)], undefined, { details: { shipping: null } });
    const waiting = await unpriced.run("deep");
    assert.deepEqual([waiting.gradeOpen, waiting.awaitingDelivery], [true, true], "it can still have its delivery looked up");
    const settled = await check([full(ROWS[0]!)]);
    assert.equal((await settled.run("deep")).gradeOpen, undefined);
});
