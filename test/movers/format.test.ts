import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { readSearchWords, wordFields } from "../../shared/search-words.ts";
import { dollarMoves, dollars, findQuery, listEndText, money, percent, salesText, sinceText, sparkPoints, updatedText, valueQuery } from "../../client/src/components/movers/format.ts";
import type { MoverRow } from "../../shared/movers/types.ts";

const row = (changeUsd: number, extra: Partial<MoverRow> = {}): MoverRow => ({ tcgplayerId: String(Math.abs(changeUsd) * 100 + 1), name: "Card", set: "Set", number: "1", printing: "Holofoil",
    price: 100, previousPrice: 100 - changeUsd, changePct: changeUsd, changeUsd, sales7d: 4, sales30d: 12, ...extra });

test("formats money, percent and dollar moves with real signs", () => {
    assert.equal(money(96), "$96.00");
    assert.equal(money(1180.4), "$1,180");
    assert.equal(percent(64.4), "+64%");
    assert.equal(percent(-4.54), "\u22124.5%");
    assert.equal(percent(3), "+3%");
    assert.equal(percent(-0.02), "\u22120.02%", "a tiny move never reads as 0%");
    assert.equal(percent(0.1), "+0.1%");
    assert.equal(dollars(-12.5), "\u2212$12.50");
});

test("updated text says today, yesterday, or the date", () => {
    const now = new Date(2026, 11, 20, 15, 0);
    assert.match(updatedText(new Date(2026, 11, 20, 7, 4).toISOString(), now), /^Updated today, 7:04\sAM\.$/);
    assert.match(updatedText(new Date(2026, 11, 19, 7, 4).toISOString(), now), /^Updated yesterday, /);
    assert.match(updatedText(new Date(2026, 11, 2, 7, 4).toISOString(), now), /^Updated Dec 2, /);
    assert.equal(updatedText(null, now), "");
});

test("since text names the day the changes are measured from", () => {
    const at = "2026-12-23T13:10:04.551Z";
    assert.equal(sinceText(at, "24h"), "Since Dec 22.");
    assert.equal(sinceText(at, "7d"), "Since Dec 16.");
    assert.equal(sinceText("2027-01-10T13:10:00Z", "30d"), "Since Dec 11.");
    assert.equal(sinceText(null, "24h"), "");
});

test("sales text follows the window", () => {
    assert.equal(salesText(row(5), "7d"), "4 sales");
    assert.equal(salesText(row(5), "30d", true), "12 Near Mint sales this month");
    assert.equal(salesText(row(5, { sales7d: 1 }), "24h", true), "1 Near Mint sale this week");
    assert.equal(salesText(row(5, { sales7d: 0, weekLow: true }), "24h", true), "12 Near Mint sales this month");
});

test("a short list says it is every card that moved", () => {
    assert.equal(listEndText(82, "down", "24h", 20), "That's all 82 cards at $20 and up that fell in the last 24 hours with enough sales to count.");
    assert.equal(listEndText(1, "up", "30d", 500), "That's the only card at $500 and up that rose in the last 30 days with enough sales to count.");
});

test("dollar moves rank the same rows by dollars", () => {
    const rows = [row(5), row(200), row(40), row(-30)];
    assert.deepEqual(dollarMoves(rows, "up", 2).map(r => r.changeUsd), [200, 40]);
    assert.deepEqual(dollarMoves(rows, "down").map(r => r.changeUsd), [-30]);
});

test("sparkline points span the box", () => {
    assert.equal(sparkPoints([1]), null);
    assert.equal(sparkPoints([1, 2]), "0.0,28.0 100.0,2.0");
});

test("Movers copy never shows uncertainty wording", () => {
    const dir = path.resolve(import.meta.dirname, "../../client/src/components/movers");
    const text = fs.readdirSync(dir).filter(f => f.endsWith(".tsx") || f.endsWith(".ts")).map(f => fs.readFileSync(path.join(dir, f), "utf8")).join("\n");
    assert.doesNotMatch(text, /\b(might|maybe|perhaps|uncertain|approximately|estimated|unverified|may be)\b/i);
});

test("Check value search text for a row", () => {
    assert.equal(valueQuery(row(1, { name: "Charizard V (Full Art)", set: "SWSH09: Brilliant Stars", number: "153/172", printing: "Holofoil" })), "Charizard V (Full Art) Brilliant Stars 153/172");
    assert.equal(valueQuery(row(1, { name: "Lapras (10)", set: "Fossil", number: "10/62", printing: "Unlimited Holofoil" })), "Lapras Fossil 10/62");
    assert.equal(valueQuery(row(1, { name: "Mew", set: "XY - Fates Collide", number: "29/124", printing: "Reverse Holofoil" })), "reverse holo Mew XY - Fates Collide 29/124");
    assert.equal(valueQuery(row(1, { name: "Ancient Mew", set: "Miscellaneous Cards & Products", number: "1", printing: "Holofoil" })), "Ancient Mew 1");
    assert.equal(valueQuery(row(1, { name: "Dragonite (19)", set: "Fossil", number: "19/62", printing: "1st Edition" })), "1st edition Dragonite Fossil 19/62");
});

test("Find search text for a row names the exact printing, in words the search box understands", () => {
    const asked = (name: string, set: string, number: string, printing: string) => {
        const { edition, finish, number: read } = wordFields(readSearchWords(findQuery(row(1, { name, set, number, printing }))));
        assert.equal(read ?? number, number);
        return [edition, finish];
    };
    assert.equal(findQuery(row(1, { name: "Rayquaza EX (Shiny)", set: "XY Promos", number: "XY69", printing: "Holofoil" })), "Rayquaza EX (Shiny) XY Promos XY69 holo");
    assert.deepEqual(asked("Pikachu", "SV: Scarlet & Violet 151", "025/165", "Normal"), [undefined, "non-holo"]);
    assert.deepEqual(asked("Mew", "XY - Fates Collide", "29/124", "Reverse Holofoil"), [undefined, "reverse-holo"]);
    assert.deepEqual(asked("Lapras (10)", "Fossil", "10/62", "Unlimited Holofoil"), ["unlimited", "holo"]);
    assert.deepEqual(asked("Lapras (10)", "Fossil", "10/62", "1st Edition Holofoil"), ["first-edition", "holo"]);
    // The label names no finish, so Find's own catalog settles it.
    assert.deepEqual(asked("Dragonite (19)", "Fossil", "19/62", "1st Edition"), ["first-edition", undefined]);
});
