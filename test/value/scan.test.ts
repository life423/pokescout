import test from "node:test";
import assert from "node:assert/strict";
import { CardScanUnreadable, narrowByScan, parseCardScan, scanForValue, scanTarget, type CardScanReading } from "../../server/value/scan.ts";
import type { PrintingOption } from "../../server/value/service.ts";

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
