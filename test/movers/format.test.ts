import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { dollarMoves, dollars, money, percent, salesText, sparkPoints, updatedText } from "../../client/src/components/movers/format.ts";
import type { MoverRow } from "../../shared/movers/types.ts";

const row = (changeUsd: number, extra: Partial<MoverRow> = {}): MoverRow => ({ tcgplayerId: String(Math.abs(changeUsd) * 100 + 1), name: "Card", set: "Set", number: "1", printing: "Holofoil",
    price: 100, previousPrice: 100 - changeUsd, changePct: changeUsd, changeUsd, sales7d: 4, sales30d: 12, ...extra });

test("formats money, percent and dollar moves with real signs", () => {
    assert.equal(money(96), "$96.00");
    assert.equal(money(1180.4), "$1,180");
    assert.equal(percent(64.4), "+64%");
    assert.equal(percent(-4.54), "\u22124.5%");
    assert.equal(percent(3), "+3%");
    assert.equal(dollars(-12.5), "\u2212$12.50");
});

test("updated text says today, yesterday, or the date", () => {
    const now = new Date(2026, 11, 20, 15, 0);
    assert.match(updatedText(new Date(2026, 11, 20, 7, 4).toISOString(), now), /^Updated today, 7:04\sAM\.$/);
    assert.match(updatedText(new Date(2026, 11, 19, 7, 4).toISOString(), now), /^Updated yesterday, /);
    assert.match(updatedText(new Date(2026, 11, 2, 7, 4).toISOString(), now), /^Updated Dec 2, /);
    assert.equal(updatedText(null, now), "");
});

test("sales text follows the window", () => {
    assert.equal(salesText(row(5), "7d"), "4 sales");
    assert.equal(salesText(row(5), "30d", true), "12 Near Mint sales this month");
    assert.equal(salesText(row(5, { sales7d: 1 }), "24h", true), "1 Near Mint sale this week");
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
