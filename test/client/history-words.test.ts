import assert from "node:assert/strict";
import test from "node:test";
import type { HistoryEntry } from "../../shared/history.ts";
import { dealsNow, dealsText, copiesText, startFrom, targetFrom } from "../../client/src/components/history/deals.ts";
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
    const row = (result: HistoryEntry["result"], detail = "") => rowText({ id: "", kind: "find", at: new Date().toISOString(), name: "", imageUrl: null, detail, result });
    assert.equal(price(123_456), "$1,234.56");
    assert.deepEqual(row({ kind: "find", bestCents: null, copies: 0 }, "Fossil"), { figure: "No match", note: "", line: "Fossil" });
    assert.equal(row({ kind: "find", bestCents: 42_800, copies: 1 }).note, "only match");
    // Entries saved before Pokescout's own price was kept have none.
    assert.deepEqual(row({ kind: "value", tcgplayerCents: 100, estimateCents: 200 } as HistoryEntry["result"]), { figure: "$1", note: "TCGplayer", line: "" });
    assert.deepEqual(row({ kind: "flip", flips: 0, bestProfitCents: null }), { figure: "0 flips", note: "", line: "Nothing met your goals" });
    assert.deepEqual(row({ kind: "flip", flips: 2, bestProfitCents: 8_229 }, "151"), { figure: "+$82.29", note: "best flip", line: "151 · 2 flips found" });
    assert.equal(row({ kind: "auctions", auctions: 1, windowHours: 1 }).figure, "1 auction");
    // One saved without its time window still has a row.
    assert.equal(row({ kind: "auctions", auctions: 1 } as never).note, "");
});

const line = (over: Partial<HistoryEntry>, hoursOld: number): HistoryEntry => ({ id: "f", kind: "find", at: new Date(Date.now() - hoursOld * 3_600_000).toISOString(), name: "Charizard", detail: "Base Set · 4/102", imageUrl: null, result: { kind: "find", bestCents: 68_900, copies: 5 }, ...over });
const priced: HistoryEntry = line({ id: "v", kind: "value", result: { kind: "value", pokescoutCents: 73_329, tcgplayerCents: 97_923, estimateCents: 70_114 } }, 1);
test("a card's row leads with deals only while their listings may be shown, then with its price", () => {
    const says = (entry: HistoryEntry, left?: Parameters<typeof rowText>[1]) => { const { figure, note } = rowText(entry, left); return `${figure} ${note}`; };
    assert.equal(says(line({}, 1)), "$689 best of 5");
    assert.equal(says(line({}, 6.1)), "5 deals out of date");
    assert.equal(says(line({ also: priced }, 6.1)), "$733.29 Pokescout price");
    assert.equal(says({ ...priced, also: line({}, 2) }), "$689 best of 5");
    assert.equal(says({ ...priced, also: line({}, 30) }), "$733.29 Pokescout price");
    assert.equal(says(line({ also: priced, result: { kind: "find", bestCents: null, copies: 0 } }, 1)), "$733.29 Pokescout price");
    assert.equal(says(line({}, 1), { count: 3, bestCents: 70_250, best: true }), "$702.50 best of 3 left");
    assert.equal(says(line({}, 1), { count: 0, bestCents: null, best: false }), "0 deals all gone");
});

const copy = (itemId: string, totalCents: number) => ({ itemId, title: "", url: "", imageUrl: null, condition: "near-mint", psa: 8, cgc: 8, slab: null, totalCents });
const copies = [copy("a", 100_00), copy("b", 110_00), copy("c", 120_00)];
const here = (itemId: string, totalCents: number) => ({ itemId, state: "here" as const, totalCents });
test("a recheck drops what is gone or changed, and names a best pick only while no new price could change it", () => {
    const says = (...now: Parameters<typeof dealsNow>[1]) => { const deals = dealsNow(copies, now), { title, text } = dealsText(deals, "Found today at 9:00 AM", "9:00 AM"); return [deals.left.map(({ copy }) => copy.itemId).join(""), deals.best, title, text]; };
    assert.deepEqual(says(here("a", 100_00), here("b", 110_00), here("c", 120_00)), ["abc", true, "Found today at 9:00 AM", "All 3 are still for sale at the same price."]);
    assert.deepEqual(says({ itemId: "a", state: "gone" }, here("b", 110_00), { itemId: "c", state: "changed" }), ["b", true, "1 of 3 deals is left", "Since 9:00 AM, 1 is gone and 1 listing has changed, so they're not shown."]);
    assert.deepEqual(says(...["a", "b", "c"].map(itemId => ({ itemId, state: "gone" as const }))), ["", false, "All 3 deals are gone", "eBay no longer offers them."]);
    // The best one got dearer, or another got cheaper: either could be the better buy now.
    assert.deepEqual(says(here("a", 115_00), here("b", 110_00), here("c", 120_00)).slice(0, 2), ["abc", false]);
    assert.deepEqual(says(here("a", 100_00), here("b", 99_00), here("c", 120_00)).slice(1), [false, "Found today at 9:00 AM", "All 3 are still for sale. 1 has a new price."]);
    assert.equal(says(here("a", 95_00), here("b", 110_00), here("c", 125_00))[1], true);
    // eBay couldn't be read: the prices are the ones found, and say from when.
    assert.deepEqual(says(), ["abc", true, "Found today at 9:00 AM", "eBay couldn't be checked just now. Prices are from 9:00 AM."]);
});
test("a price check becomes a search for the same printing and condition, and back", () => {
    const printing = { name: "Charizard", set: "Base Set", number: "4/102", finish: "holo", edition: "shadowless" } as Parameters<typeof startFrom>[0]["printing"];
    const card = { name: "Charizard", set: "Base Set", number: "4/102", finish: "holo", edition: "shadowless", minPrice: null, maxPrice: null };
    assert.deepEqual(startFrom({ printing, target: { kind: "raw", condition: "LP" } }).criteria, { ...card, grader: "raw", condition: "lightly-played" });
    assert.deepEqual(startFrom({ printing: { ...printing, edition: null }, target: { kind: "graded", grader: "CGC", grade: "10", qualifier: "Pristine" } }).criteria.edition, undefined);
    assert.deepEqual(startFrom({ printing, target: { kind: "graded", grader: "SGC", grade: "9", qualifier: null } }).criteria, { ...card, grader: "raw", condition: "any" });
    assert.deepEqual(targetFrom({ name: "x", grader: "PSA", grade: "9" }), { kind: "graded", grader: "PSA", grade: "9", qualifier: null });
    assert.deepEqual(targetFrom({ name: "x", condition: "near-mint" }), { kind: "raw", condition: "NM" });
    assert.equal(targetFrom({ name: "x", condition: "mint-or-near-mint" }), undefined);
    assert.equal(copiesText({ grader: "PSA", grade: "10" }), "PSA 10 copies");
    assert.equal(copiesText({ condition: "near-mint" }), "near mint copies");
});
