import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { candidates, displayName, moverFor, rankMovers } from "../../server/movers/rank.ts";
import type { JustTcgCard, JustTcgVariant } from "../../server/movers/scan.ts";

type Market = { price: number; d24?: number | null; d7?: number; d30?: number; s7?: number; s30?: number };
function variant(condition: string, printing: string, m: Market, extra: Partial<JustTcgVariant> = {}): JustTcgVariant {
    const periods: Record<string, { change_pct: number; sales_count: number }> = {};
    if (m.s7 !== undefined) periods["7d"] = { change_pct: m.d7 ?? 0, sales_count: m.s7 };
    if (m.s30 !== undefined) periods["30d"] = { change_pct: m.d30 ?? 0, sales_count: m.s30 };
    return { condition, type: "raw", printing, language: "English", grading: null,
        markets: [{ price: m.price, change_24h_pct: m.d24 === undefined ? 0 : m.d24, periods }], ...extra };
}
let nextId = 1000;
function card(variants: JustTcgVariant[], set = "Evolving Skies", name = "Umbreon VMAX"): JustTcgCard {
    const id = String(nextId++);
    return { id: "c" + id, name, number: "215/203", set: { name: set }, external_ids: { tcgplayer: id }, variants };
}
const busy = { s7: 10, s30: 30 };
const nm = (m: Market, printing = "Holofoil", extra?: Partial<JustTcgVariant>) => variant("Near Mint", printing, { ...busy, ...m }, extra);

test("keeps only Near Mint, raw, English rows at $20 and up", () => {
    const rows = candidates([
        card([nm({ price: 100, d7: 10 })]),
        card([variant("Lightly Played", "Holofoil", { price: 100, d7: 10, ...busy })]),
        card([nm({ price: 100, d7: 10 }, "Holofoil", { grading: { company: "PSA", grade: 10 } })]),
        card([nm({ price: 100, d7: 10 }, "Holofoil", { type: "graded" })]),
        card([nm({ price: 100, d7: 10 }, "Holofoil", { language: "Japanese" })]),
        card([nm({ price: 19.99, d7: 10 })]),
    ]);
    assert.equal(rows.length, 1);
    assert.equal(rows[0]!.base.price, 100);
});

test("24h and 7d lists need 3 sales in 7 days and 5 in 30; the 30d list needs 8 in 30", () => {
    const [few7] = candidates([card([nm({ price: 50, d24: 5, d7: 5, d30: 5, s7: 2, s30: 20 })])]);
    assert.equal(moverFor(few7!, "24h"), null);
    assert.equal(moverFor(few7!, "7d"), null);
    assert.ok(moverFor(few7!, "30d"), "30d only needs 30-day sales");

    const [few30] = candidates([card([nm({ price: 50, d24: 5, d7: 5, d30: 5, s7: 3, s30: 4 })])]);
    assert.equal(moverFor(few30!, "7d"), null);
    assert.equal(moverFor(few30!, "30d"), null);

    const [edge] = candidates([card([nm({ price: 50, d24: 5, d7: 5, d30: 5, s7: 3, s30: 7 })])]);
    assert.ok(moverFor(edge!, "24h"));
    assert.ok(moverFor(edge!, "7d"));
    assert.equal(moverFor(edge!, "30d"), null, "7 sales in 30 days is short of 8");

    const [missing] = candidates([card([variant("Near Mint", "Holofoil", { price: 50, d24: 5 })])]);
    assert.equal(missing!.base.sales7d, 0, "a missing window counts as no sales");
    assert.equal(moverFor(missing!, "24h"), null);
});

test("drops Base Set 1st Edition (Shadowless) records but keeps other 1st Editions", () => {
    const rows = candidates([
        card([nm({ price: 900, d7: 40 }, "1st Edition")], "Base Set (Shadowless)", "Charizard"),
        card([nm({ price: 900, d7: 40 }, "1st Edition Holofoil")], "Base Set", "Charizard"),
        card([nm({ price: 300, d7: 40 }, "Unlimited Holofoil")], "Base Set", "Charizard"),
        card([nm({ price: 200, d7: 40 }, "1st Edition")], "Fossil", "Gengar"),
    ]);
    assert.deepEqual(rows.map(row => `${row.base.set}|${row.base.printing}`), ["Base Set|Unlimited Holofoil", "Fossil|1st Edition"]);
});

test("drops outliers: previous price under $5 and rises over 500%", () => {
    const [cheapStart] = candidates([card([nm({ price: 24, d7: 400 })])]); // previous $4.80
    assert.equal(moverFor(cheapStart!, "7d"), null);
    const [huge] = candidates([card([nm({ price: 2000, d7: 41566.67 })])]);
    assert.equal(moverFor(huge!, "7d"), null);
    const [atCap] = candidates([card([nm({ price: 600, d7: 500 })])]);
    assert.ok(moverFor(atCap!, "7d"), "exactly +500% stays");
    const [flat] = candidates([card([nm({ price: 60, d7: 0 })])]);
    assert.equal(moverFor(flat!, "7d"), null, "no move, no row");
});

test("drops a printing whose Near Mint price is below its Lightly Played price", () => {
    const rows = candidates([card([
        nm({ price: 40, d7: 20 }, "Holofoil"),
        variant("Lightly Played", "Holofoil", { price: 55 }),
        nm({ price: 80, d7: 20 }, "Reverse Holofoil"),
        variant("Lightly Played", "Reverse Holofoil", { price: 60 }),
    ])]);
    assert.deepEqual(rows.map(row => row.base.printing), ["Reverse Holofoil"]);
});

test("computes previous price and dollar change from the window's percent", () => {
    const [row] = candidates([card([nm({ price: 120, d24: -4, d7: 20, d30: -25 })])]);
    const week = moverFor(row!, "7d")!;
    assert.equal(week.previousPrice, 100);
    assert.equal(week.changeUsd, 20);
    assert.equal(week.changePct, 20);
    const month = moverFor(row!, "30d")!;
    assert.equal(month.previousPrice, 160);
    assert.equal(month.changeUsd, -40);
    assert.equal(moverFor(candidates([card([nm({ price: 120, d24: null, d7: 20 })])])[0]!, "24h"), null, "no 24h change, no 24h row");
});

test("ranks by percent per window and direction, top N each", () => {
    const cards = Array.from({ length: 30 }, (_, i) => card([nm({ price: 100, d24: i % 2 ? i : -i, d7: i + 1, d30: -(i + 1) })]));
    const lists = rankMovers(cards, 10);
    assert.equal(lists["7d-up"].length, 10);
    assert.deepEqual(lists["7d-up"].slice(0, 3).map(row => row.changePct), [30, 29, 28]);
    assert.equal(lists["7d-down"].length, 0);
    assert.deepEqual(lists["30d-down"].slice(0, 2).map(row => row.changePct), [-30, -29]);
    assert.ok(lists["24h-up"].every(row => row.changePct > 0));
    assert.ok(lists["24h-down"].every(row => row.changePct < 0));
    assert.equal(lists["24h-down"][0]!.changePct, -28);
});

test("strips the repeated number from JustTCG names", () => {
    assert.equal(displayName({ name: "Mega Gengar ex - 056/094", number: "056/094" }), "Mega Gengar ex");
    assert.equal(displayName({ name: "Friends in Sinnoh - 131/159 (2023)", number: "131/159" }), "Friends in Sinnoh (2023)");
    assert.equal(displayName({ name: "Giratina (What's Your Favorite Stamp)", number: "045/103" }), "Giratina (What's Your Favorite Stamp)");
});

test("ranks real JustTCG v2 records (trimmed probe pages)", () => {
    const pages = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures/justtcg-pages.json"), "utf8")) as Array<{ data: JustTcgCard[] }>;
    const lists = rankMovers(pages.flatMap(page => page.data));
    const all = Object.values(lists).flat();
    assert.ok(all.length > 0);
    for (const row of all) {
        assert.match(row.tcgplayerId, /^[1-9]\d*$/);
        assert.ok(row.price >= 20 && row.previousPrice >= 5 && row.changePct <= 500);
    }
    // The +41,566% Friends in Sinnoh record never reaches a list.
    assert.ok(!all.some(row => row.name.startsWith("Friends in Sinnoh")));
});
