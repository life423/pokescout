import { test } from "node:test";
import assert from "node:assert/strict";
import { askedFloor, gradeNext, oneLower, type Gradable } from "../../server/auctions/choose.ts";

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
