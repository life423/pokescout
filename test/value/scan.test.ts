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

test("scan: the photo settles the printing when it can, and leaves the choice when it can't", () => {
    assert.deepEqual(narrowByScan(choices, reading()).map(item => [item.set, item.firstEdition]), [["Base Set (Shadowless)", false]]);
    assert.deepEqual(narrowByScan(choices, reading({ firstEdition: true })).map(item => item.firstEdition), [true]);
    assert.deepEqual(narrowByScan(choices, reading({ shadowless: false })).map(item => item.set), ["Base Set"]);
    assert.equal(narrowByScan(choices, reading({ shadowless: null, set: null })).length, 2);
    // Catalog set names carry codes: "Evolving Skies" still finds "SWSH07: Evolving Skies".
    const skies = [option("SWSH07: Evolving Skies"), option("Celebrations")];
    assert.deepEqual(narrowByScan(skies, reading({ set: "Evolving Skies", shadowless: null })).map(item => item.set), ["SWSH07: Evolving Skies"]);
    // A finish no printing has doesn't empty the list.
    assert.equal(narrowByScan(choices, reading({ finish: "reverse-holo", shadowless: null, set: null })).length, 2);
});

test("scan: opens on the slab's grade, or the condition from the photo", () => {
    assert.deepEqual(scanTarget(reading({ slab: { grader: "PSA", grade: "9" } })), { kind: "graded", grader: "PSA", grade: "9", qualifier: null });
    assert.deepEqual(scanTarget(reading()), { kind: "raw", condition: "LP" });
    assert.deepEqual(scanTarget(reading({ slab: { grader: "other", grade: "10" }, condition: null })), null);
});

test("scan: one read, then the printing search; a misread set falls back to name and number", async () => {
    let reads = 0;
    const asked: unknown[] = [];
    const result = await scanForValue("data:image/jpeg;base64,AAAA", undefined, {
        read: async () => { reads++; return reading({ set: "Base", shadowless: null }); },
        printings: (async (card: { set?: string | null }) => { asked.push(card.set ?? null); return card.set ? [] : choices; }) as never });
    assert.equal(reads, 1);
    assert.deepEqual(asked, ["Base", null]);
    assert.deepEqual(result.target, { kind: "raw", condition: "LP" });
    assert.ok(result.options.length >= 1);
});
