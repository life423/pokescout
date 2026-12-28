import { test } from "node:test";
import assert from "node:assert/strict";
import { askedFloor, askedWorth, bestWorth, gradeNext, oneLower, type Gradable } from "../../server/auctions/choose.ts";
import { stillLower } from "../../shared/auctions/room.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import type { CardValue } from "../../shared/market-value.ts";

const value = { target: { kind: "raw" }, conditions: [{ condition: "NM", price: 40, salesUsed: 8 }, { condition: "LP", price: 20, salesUsed: 12 },
    { condition: "MP", price: 15, salesUsed: 9 }] } as unknown as CardValue;
const search = (condition: string, extra = {}) => parseCardSearch({ name: "Chansey", number: "3/102", set: "Base Set", finish: "holo", edition: "unlimited", condition, ...extra });

test("one condition lower never reaches damaged, and a search with no floor has none", () => {
    assert.equal(askedFloor("lightly-played-or-better"), "LP");
    assert.equal(oneLower("lightly-played-or-better")?.code, "MP");
    assert.equal(oneLower("near-mint")?.code, "LP");
    for (const filter of ["any", "exclude-damaged", "mint", "heavily-played", "damaged"] as const) assert.equal(oneLower(filter), null, filter);
});

test("order: could lead, already matching, just below, too dear; a copy of unknown worth is not last", () => {
    const now = Date.parse("2026-12-21T00:00:00Z");
    const row = (id: string, nextBid: number, best: number | null, matches: boolean): Gradable => ({ best, matches,
        card: { id, nextBid, worth: best, predicted: null, shipping: 0, endTime: "2026-12-21T00:30:00Z" } as Gradable["card"] });
    const waiting = [row("dear", 120, 20, true), row("below", 15, 20, false), row("matching", 15, 20, true), row("unknown", 10, null, false), row("lead", 5, 40, false)];
    const order: string[] = [];
    while (waiting.length) { const next = gradeNext(waiting, 10, now)!; order.push(next.card.id); waiting.splice(waiting.indexOf(next), 1); }
    assert.deepEqual(order, ["lead", "matching", "below", "unknown", "dear"]);
});

test("an exact condition counts no upgrade it would refuse; or better counts it", () => {
    const card = { grade: "LP", worth: 20 };
    assert.equal(bestWorth(value, card, search("lightly-played"), false), 20);
    assert.equal(bestWorth(value, card, search("lightly-played-or-better"), false), 40);
    assert.equal(bestWorth(value, { grade: "MP", worth: 15 }, search("lightly-played"), false), 20);
    assert.equal(askedWorth(value, search("lightly-played")), 20);
    assert.equal(askedWorth(value, search("lightly-played-or-better")), 40);
});

test("thin sales or any edition never push a copy back", () => {
    const thin = { ...value, conditions: value.conditions.map(row => ({ ...row, salesUsed: 2 })) } as CardValue;
    assert.equal(askedWorth(thin, search("lightly-played")), null);
    assert.equal(askedWorth(value, search("lightly-played", { edition: "any" })), null);
});

test("ordering moves the likely price with the worth, so a borderline copy takes no grade from a real leader", () => {
    const now = Date.parse("2026-12-21T00:00:00Z");
    const card = (id: string, worth: number, predicted: number) => ({ id, nextBid: 5, worth, predicted, shipping: 0, endTime: "2026-12-22T00:00:00Z" }) as Gradable["card"];
    // At $40 with the $20 condition's forecast left in place it would show about $25 of room; moved together, about $5.
    const borderline = { card: card("borderline", 20, 18), best: 40, matches: false }, leader = { card: card("leader", 40, 20), best: 40, matches: true };
    assert.equal(gradeNext([borderline, leader], 15, now)!.card.id, "leader");
});

test("a lower copy leaves its list once the bid passes its worth", () => {
    const now = Date.parse("2026-12-21T00:00:00Z");
    const card = { id: "a", worth: 15, predicted: 13, nextBid: 10, shipping: 1, endTime: "2026-12-21T00:30:00Z" };
    assert.equal(stillLower(card, now), true);
    assert.equal(stillLower({ ...card, nextBid: 18 }, now), false);
});
