import assert from "node:assert/strict";
import test from "node:test";
import type { HistoryEntry } from "../../shared/history.ts";
import { checkedText, dayText, price, rowText } from "../../client/src/components/history/words.ts";

const at = (day: number, hour: number, year = 2026) => new Date(year, 11, day, hour, 5);
test("days read the way people say them, by the calendar and not by 24 hours", () => {
    const now = at(24, 1);
    assert.equal(dayText(at(24, 0).toISOString(), now), "Today");
    assert.equal(dayText(at(23, 23).toISOString(), now), "Yesterday");
    assert.equal(dayText(at(22, 23).toISOString(), now), "December 22");
    assert.equal(dayText(at(22, 23, 2025).toISOString(), now), "December 22, 2025");
    assert.equal(checkedText(at(23, 13).toISOString(), "Graded", now), "Graded yesterday at 1:05 PM");
    assert.equal(checkedText(at(20, 13).toISOString(), undefined, now), "Checked December 20 at 1:05 PM");
});
test("a row leads with what came back, and says so when nothing did", () => {
    const row = (result: HistoryEntry["result"], detail = "") => rowText({ id: "", kind: "find", at: "", name: "", imageUrl: null, detail, result });
    assert.equal(price(123_456), "$1,234.56");
    assert.deepEqual(row({ kind: "find", bestCents: null, copies: 0 }, "Fossil"), { figure: "No match", note: "", line: "Fossil" });
    assert.equal(row({ kind: "find", bestCents: 42_800, copies: 1 }).note, "only match");
    // Entries saved before Pokescout's own price was kept have none.
    assert.deepEqual(row({ kind: "value", tcgplayerCents: 100, estimateCents: 200 } as HistoryEntry["result"]), { figure: "$1", note: "TCGplayer", line: "" });
    assert.deepEqual(row({ kind: "flip", flips: 0, bestProfitCents: null }), { figure: "0 flips", note: "", line: "Nothing met your goals" });
    assert.deepEqual(row({ kind: "flip", flips: 2, bestProfitCents: 8_229 }, "151"), { figure: "+$82.29", note: "best flip", line: "151 · 2 flips found" });
    assert.equal(row({ kind: "auctions", auctions: 1, windowHours: 1 }).figure, "1 auction");
});
