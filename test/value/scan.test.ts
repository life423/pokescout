import test from "node:test";
import { scanDetails, scannedGrade, scanReleaseYear, initialSearch } from "../../client/src/components/find/search-fields.ts";
import { createSearchPlanner } from "../../server/search/plan.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import assert from "node:assert/strict";
import { CardScanUnreadable, narrowByScan, parseCardScan, scanCard, scanForValue, scanTarget, type CardScanReading } from "../../server/value/scan.ts";
import { resolvePkmnPricesCatalog } from "../../server/search/catalog/pkmnprices-catalog.ts";
import { printingOptions, type PrintingOption } from "../../server/value/service.ts";

const reading = (extra: Partial<CardScanReading> = {}): CardScanReading => ({ name: "Blastoise", number: "2/102", set: "Base Set", finish: "holo", firstEdition: false,
    shadowless: true, slab: null, condition: "LP", ...extra });
const option = (set: string, firstEdition = false, finish: PrintingOption["finish"] = "holo"): PrintingOption =>
    ({ catalogId: `pkmnprices-${set.length}`, name: "Blastoise", number: "2/102", set, finish, firstEdition, edition: firstEdition ? "first-edition" : null, image: null });
const choices = [option("Base Set"), option("Base Set (Shadowless)"), option("Base Set (Shadowless)", true)];

test("scan: the model's reading is checked before it is used", () => {
    const parsed = parseCardScan({ isCard: true, name: " Blastoise ", number: "2/102", set: null, finish: "holo", firstEdition: false, shadowless: null, slab: null, condition: "NM", problem: null });
    assert.equal(parsed.name, "Blastoise");
    assert.equal(parsed.condition, "NM");
    assert.throws(() => parseCardScan({ isCard: false, name: null, problem: "The card is cut off." }), (error: Error) => error instanceof CardScanUnreadable && /cut off/.test(error.message));
    assert.equal(parseCardScan({ isCard: true, name: "X", condition: "Mint", finish: "gold", slab: { grader: "ACE", grade: "10" } }).condition, null);
});

test("scan: a printed possessive uses the catalog spelling and keeps the full number across set fallback", async () => {
    const rosa = { ...option("ME03: Perfect Order"), name: "Rosa's Encouragement", number: "123/088" };
    for (const set of [null, "Perfect Order", "Wrong Set"]) {
        const queries: unknown[] = [];
        const result = await scanForValue("data:image/jpeg;base64,AAAA", undefined, {
            read: async () => reading({ name: "Rosa’s Encouragement", number: rosa.number, set, shadowless: null }),
            printings: async query => {
                queries.push(query);
                return query.name === rosa.name && query.number === rosa.number && query.set !== "Wrong Set" ? [rosa] : [];
            },
        });
        assert.deepEqual(result.options, [rosa]);
        assert.equal(result.reading.name, "Rosa’s Encouragement");
        assert.equal(!!result.otherSet, set === "Wrong Set");
        assert.equal(queries.length, set === "Wrong Set" ? 2 : 1);
    }
});

test("scan: every edition stays a choice, the one the photo points to first", () => {
    const order = (extra: Partial<CardScanReading>) => narrowByScan(choices, reading(extra)).map(item => [item.set, item.firstEdition]);
    assert.deepEqual(order({}), [["Base Set (Shadowless)", false], ["Base Set", false], ["Base Set (Shadowless)", true]]);
    assert.deepEqual(order({ firstEdition: true })[0], ["Base Set (Shadowless)", true]);
    assert.deepEqual(order({ shadowless: false })[0], ["Base Set", false]);
    assert.equal(narrowByScan(choices, reading({ shadowless: null, set: null })).length, 3);
    // "Base Set Shadowless" as read from the photo keeps both Base Set records.
    assert.equal(narrowByScan(choices, reading({ set: "Base Set Shadowless" })).length, 3);
    // Catalog set names carry codes: "Evolving Skies" still finds "SWSH07: Evolving Skies".
    const skies = [option("SWSH07: Evolving Skies"), option("Celebrations")];
    assert.deepEqual(narrowByScan(skies, reading({ set: "Evolving Skies", shadowless: null })).map(item => item.set), ["SWSH07: Evolving Skies"]);
    // A finish no printing has doesn't empty the list.
    assert.equal(narrowByScan(choices, reading({ finish: "reverse-holo", shadowless: null, set: null })).length, 3);
});

test("scan: a raw card opens on every condition; only a slab's grade is a starting point", () => {
    assert.deepEqual(scanTarget(reading({ slab: { grader: "PSA", grade: "9" } })), { kind: "graded", grader: "PSA", grade: "9", qualifier: null });
    assert.equal(scanTarget(reading()), null);
    assert.equal(scanTarget(reading({ slab: { grader: "other", grade: "10" }, condition: null })), null);
});

test("scan: a Base Set match brings in the other Base Set record, so Shadowless and 1st Edition are choices", async () => {
    const asked: unknown[] = [];
    const result = await scanForValue("data:image/jpeg;base64,AAAA", undefined, {
        read: async () => reading(),
        printings: (async (card: { set?: string | null }) => {
            asked.push(card.set ?? null);
            if (card.set === "Base Set (Shadowless)") return [option("Base Set (Shadowless)"), option("Base Set (Shadowless)", true), { ...option("Base Set (Shadowless)"), number: "3/102" }];
            return [option("Base Set")];
        }) as never });
    assert.deepEqual(asked, ["Base Set", "Base Set (Shadowless)", CLASSIC]);
    assert.deepEqual(result.options.map(item => [item.set, item.firstEdition]), [["Base Set (Shadowless)", false], ["Base Set", false], ["Base Set (Shadowless)", true]]);
    assert.equal(result.reading.condition, null);
    assert.equal(result.target, null);
});

test("scan: one read, then the printing search; a misread set falls back to name and number", async () => {
    let reads = 0;
    const asked: unknown[] = [];
    const result = await scanForValue("data:image/jpeg;base64,AAAA", undefined, {
        read: async () => { reads++; return reading({ set: "Base", shadowless: null }); },
        printings: (async (card: { set?: string | null }) => { asked.push(card.set ?? null); return card.set ? [] : choices; }) as never });
    assert.equal(reads, 1);
    assert.deepEqual(asked, ["Base", null, CLASSIC]);
    assert.equal(result.target, null);
    assert.ok(result.options.length >= 1);
});

// [name as a photo reads it, number, original's set, the original's own catalog name when it differs, the reprint's]
const REPRINTED: [string, string, string, string?, string?][] = [["Blastoise", "2/102", "Base Set"], ["Venusaur", "15/102", "Base Set"], ["Charizard", "4/102", "Base Set"], ["Imposter Professor Oak", "73/102", "Base Set"],
    ["Dark Gyarados", "8/82", "Team Rocket"], ["Here Comes Team Rocket!", "15/82", "Team Rocket"], ["Rocket's Zapdos", "15/132", "Gym Challenge"], ["Cleffa", "20/111", "Neo Genesis"],
    ["Shining Magikarp", "66/64", "Neo Revelation"], ["Mew ex", "88/92", "Legend Maker"], ["Gardevoir ex", "93/101", "Dragon Frontiers", "Gardevoir ex (Delta Species)", "Gardevoir ex (Delta Species)"], ["Umbreon", "17/17", "POP Series 5", "Umbreon Star", "Umbreon Star"],
    ["Reshiram", "113/114", "Black & White", "Reshiram (Full Art)"], ["Zekrom", "114/114", "Black & White", "Zekrom (Full Art)"], ["Mewtwo EX", "54/99", "Next Destinies"], ["M Rayquaza EX", "76/108", "Roaring Skies"]];
const CLASSIC = "Celebrations: Classic Collection";
const CATALOG_SET: Record<string, string> = { "Black & White": "Black and White", "Roaring Skies": "XY - Roaring Skies" };

test("scan: a card and its Celebrations reprint are both offered unless the photo settles it", async () => {
    for (const [name, number, set, original = name, reprint = name] of REPRINTED) {
        const filed = CATALOG_SET[set] ?? set, card = (id: number, name: string, set: string, finish: PrintingOption["finish"]): PrintingOption => ({ ...option(set, false, finish), catalogId: `pkmnprices-${id}`, name, number });
        const scan = async (extra: Partial<CardScanReading>, held = [filed, CLASSIC], finish: PrintingOption["finish"] = "holo") => {
            const cards = [card(1, original, filed, finish), card(2, reprint, CLASSIC, "holo")].filter(card => held.includes(card.set));
            const result = await scanForValue("data:image/jpeg;base64,AAAA", undefined, { read: async () => reading({ name, number, set, shadowless: null, ...extra }),
                printings: (async (query: { set?: string | null }) => cards.filter(card => !query.set || card.set === (CATALOG_SET[query.set] ?? query.set) || query.set === "Celebrations" && card.set === CLASSIC)) as never });
            return { sets: result.options.map(option => option.set), otherSet: result.otherSet };
        };
        const both = { sets: [filed, CLASSIC], otherSet: undefined };
        assert.deepEqual(await scan({}), both, `${name}: the set symbol is the same on both`);
        assert.deepEqual(await scan({ set: null }), both, `${name}: no set read`);
        assert.deepEqual((await scan({ set: null }, undefined, "non-holo")).sets.sort(), both.sets.toSorted(), `${name}: the shine alone doesn't pick the set`);
        assert.deepEqual(await scan({ set: "Celebrations" }), { sets: [CLASSIC], otherSet: undefined }, `${name}: Celebrations read`);
        assert.deepEqual(await scan({ slab: { grader: "PSA", grade: "9" } }), { sets: [filed], otherSet: undefined }, `${name}: a slab's label names the set`);
        // The set that was read has no such card: nothing opens by itself.
        assert.deepEqual(await scan({}, [CLASSIC]), { sets: [CLASSIC], otherSet: true }, `${name}: only the reprint is held`);
        assert.deepEqual(await scan({ set: "Celebrations" }, [filed]), { sets: [filed], otherSet: true }, `${name}: only the original is held`);
    }
});
test("scan: a card without a reprint asks for nothing more", async () => {
    const asked: unknown[] = [];
    const result = await scanForValue("data:image/jpeg;base64,AAAA", undefined, { read: async () => reading({ name: "Gengar", number: "5/62", set: "Fossil", shadowless: null }),
        printings: (async (card: { set?: string | null }) => { asked.push(card.set); return [{ ...option("Fossil"), name: "Gengar", number: "5/62" }]; }) as never });
    assert.deepEqual([asked, result.options.length, result.otherSet], [["Fossil"], 1, undefined]);
});

const clefairy = { isCard: true, name: "Clefairy", number: "202/198", set: "Scarlet & Violet—151", finish: null,
    footer: "POR EN 094/088", labelIdentity: "POR EN #094", slab: { grader: "PSA", grade: "10" } };
const readPhoto = (fields = {}) => scanCard("mock", undefined, async () => ({ ...clefairy, ...fields }));

test("Find scan uses matching printed footer and PSA label over inferred set and number", async () => {
    const card = { ...option("ME03: Perfect Order"), name: "Clefairy", number: "094/088" };
    const result = await scanForValue("mock", undefined, { read: () => readPhoto(), printings: async query => {
        assert.deepEqual(query, { name: "Clefairy", number: "094/088", set: "Perfect Order" });
        return [card, { ...card, name: "Clefable" }, { ...card, number: "202/198" }, { ...card, set: "151" }];
    } });
    assert.deepEqual(result.options, [card]);
    const { name, set, number, finish } = result.options[0]!;
    const request = parseCardSearch({ ...initialSearch, name, set, number, finish, ...scannedGrade(result.target) });
    assert.deepEqual([request.name, request.number, request.set, request.finish, request.grader, request.grade],
        ["Clefairy", "094/088", "ME03: Perfect Order", "holo", "PSA", "10"]);
    const prepare = createSearchPlanner({
        interpret: async input => ({ input, criteria: { name: input, set: clefairy.set, number: clefairy.number },
            year: null, source: "ai", ambiguous: [], notes: [] }),
        catalog: async query => {
            assert.deepEqual([query.name, query.set, query.number], [name, set, number]);
            return { status: "matched", candidates: [{ ...card, year: 2026, finishes: [finish], sourceUrl: null }], truncated: false };
        },
        photoEditions: async choices => choices,
    });
    const plan = await prepare({ input: name, overrides: { set, number, finish, ...scannedGrade(result.target) } });
    assert.equal(plan.requiresReview, false);
    const choice = plan.choices[0]!;
    const fields = { set: "Perfect Order", number: "094/088", year: 0 };
    assert.equal(scanReleaseYear(choice, fields), 2026);
    assert.equal(scanReleaseYear({ ...choice, year: null }, fields), 0);
    assert.equal(scanReleaseYear({ ...choice, year: null }, { ...fields, year: 2026 }), 2026);
    for (const change of [{ year: 2023 }, { set: "151" }, { number: "94/198" }, { number: "94" }])
        assert.throws(() => scanReleaseYear(choice, { ...fields, ...change }), /printing/);
    assert.deepEqual([plan.criteria.grader, plan.criteria.grade, plan.criteria.number], ["PSA", "10", "094/088"]);
    assert.equal(result.reading.finish, null);
    for (const key of ["footer", "labelIdentity", "printedFooter"]) assert.equal(key in result.reading, false);
    assert.deepEqual(result.target, { kind: "graded", grader: "PSA", grade: "10", qualifier: null });
});

test("Find scan stops when printed set, number or slab evidence conflicts or is incomplete", async () => {
    for (const fields of [{ labelIdentity: "POR EN #095" }, { labelIdentity: "MEW EN #094" },
        { footer: "POR EN" }, { footer: "POR EN 094/000" }, { footer: "POR JP 094/088" },
        { footer: null }, { footer: null, labelIdentity: null }, { slab: null }])
        await assert.rejects(readPhoto(fields), CardScanUnreadable);
});

test("Find scan retains a printed identity on catalog miss without substituting a different set", async () => {
    let calls = 0;
    const result = await scanForValue("mock", undefined, { read: () => readPhoto({ slab: null, labelIdentity: null }),
        printings: async () => { calls++; return []; } });
    assert.equal(calls, 1);
    assert.deepEqual([result.reading.set, result.reading.number, result.target, result.options], ["Perfect Order", "094/088", null, []]);
});

test("Find scan keeps real finish choices and carries no slab grade from a raw photo", async () => {
    const card = { ...option("Scarlet & Violet—151", false, "non-holo"), name: "Pikachu", number: "025/165" };
    const result = await scanForValue("mock", undefined, {
        read: () => readPhoto({ name: card.name, footer: "MEW EN 025/165", labelIdentity: null, slab: null }),
        printings: async () => [card, { ...card, finish: "reverse-holo" }],
    });
    assert.deepEqual(result.options.map(option => option.finish), ["non-holo", "reverse-holo"]);
    assert.equal(scannedGrade(result.target), null);
    assert.equal(scannedGrade({ kind: "graded", grader: "SGC", grade: "10", qualifier: null }), null);
});

test("Find scan resolves an English POR illustration rare through the catalog with fixture responses only", async () => {
    const set = { id: 1, name: "ME03: Perfect Order", language: "English", card_count: 88 };
    const row = { id: 10, name: "Clefairy", number: "094", total_set_number: "088", set,
        rarity: "Illustration Rare", prices: [{ variant: "Holofoil" }] };
    const get = async (path: string) => {
        const { pathname } = new URL(path, "https://fixture.invalid");
        if (pathname === "/sets/1") return set;
        if (pathname === "/cards/10") return row;
        assert.ok(pathname === "/sets" || pathname === "/cards");
        return { data: [pathname === "/sets" ? set : row],
            pagination: { page: 1, per_page: 8, total: 1, total_pages: 1, next_cursor: null } };
    };
    const result = await scanForValue("mock", undefined, {
        read: () => readPhoto(),
        printings: (query, signal) => printingOptions(query, signal, (q, s) => resolvePkmnPricesCatalog(q, s, { get }),
            async () => { throw Error("unexpected year lookup"); }, get),
    });
    assert.deepEqual(result.options.map(o => [o.name, o.number, o.set, o.finish]), [["Clefairy", "094/088", set.name, "holo"]]);
});

test("Find keeps the printed slab and identity as overrides when a scan has no catalog options", async () => {
    const result = await scanForValue("mock", undefined, { read: () => readPhoto(), printings: async () => [] });
    assert.deepEqual(scanDetails(result), { set: "Perfect Order", number: "094/088", grader: "PSA", grade: "10" });
    const raw = await scanForValue("mock", undefined, { read: () => readPhoto({ slab: null, labelIdentity: null }), printings: async () => [] });
    assert.deepEqual(scanDetails(raw), { set: "Perfect Order", number: "094/088" });
});
