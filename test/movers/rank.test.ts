import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { mixedLists } from "../../server/movers/mixed.ts";
import { candidates, conditionLists, displayName, moverFor, rankMovers, weekCountsLow } from "../../server/movers/rank.ts";
import type { JustTcgCard, JustTcgVariant } from "../../server/movers/scan.ts";

type Range = { avg: number; min: number; max: number };
type Market = { price: number; d24?: number | null; d7?: number; d30?: number; s7?: number; s30?: number; range?: Range };
function variant(condition: string, printing: string, m: Market, extra: Partial<JustTcgVariant> = {}): JustTcgVariant {
    const periods: Record<string, { change_pct: number; sales_count: number } & Partial<Range>> = {};
    if (m.s7 !== undefined) periods["7d"] = { change_pct: m.d7 ?? 0, sales_count: m.s7 };
    // By default the 30-day range is wide and averages at today's price.
    if (m.s30 !== undefined) periods["30d"] = { change_pct: m.d30 ?? 0, sales_count: m.s30, ...(m.range ?? { avg: m.price, min: 0.01, max: 1e6 }) };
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

test("a price with no language is English", () => {
    for (const language of [null, ""]) assert.equal(candidates([card([nm({ price: 100, d7: 10 }, "Holofoil", { language })])]).length, 1);
});

test("24h and 7d lists need 3 sales in 7 days and 5 in 30; the 30d list needs 8 in 30", () => {
    const [few7] = candidates([card([nm({ price: 50, d24: 5, d7: 5, d30: 5, s7: 2, s30: 20 })])]);
    assert.equal(moverFor(few7!, "24h"), null);
    assert.equal(moverFor(few7!, "7d"), null);
    assert.ok(moverFor(few7!, "30d"), "30d only needs 30-day sales");

    const [few30] = candidates([card([nm({ price: 50, d24: 5, d7: 5, d30: 5, s7: 3, s30: 4 })])]);
    assert.equal(moverFor(few30!, "7d"), null);
    assert.equal(moverFor(few30!, "30d"), null);

    const [edge] = candidates([card([nm({ price: 50, d24: 5, d7: 5, d30: 5, s7: 3, s30: 11 })])]);
    assert.ok(moverFor(edge!, "24h"));
    assert.ok(moverFor(edge!, "7d"));
    assert.equal(moverFor(edge!, "30d"), null, "11 sales in 30 days is short of 12");
    const [quietWeek] = candidates([card([nm({ price: 50, d30: 5, s7: 1, s30: 40 })])]);
    assert.equal(moverFor(quietWeek!, "30d"), null, "the 30d list needs 2 sales in the last 7 days");
    const [month] = candidates([card([nm({ price: 50, d30: 5, s7: 2, s30: 12 })])]);
    assert.ok(moverFor(month!, "30d"));

    const [missing] = candidates([card([variant("Near Mint", "Holofoil", { price: 50, d24: 5 })])]);
    assert.equal(missing!.base.sales7d, 0, "a missing window counts as no sales");
    assert.equal(moverFor(missing!, "24h"), null);
});

test("drops Shadowless sets and Base Set 1st Edition records but keeps other 1st Editions", () => {
    const rows = candidates([
        card([nm({ price: 900, d7: 40 }, "1st Edition")], "Base Set (Shadowless)", "Charizard"),
        card([nm({ price: 180, d7: -40 }, "Unlimited")], "Base Set (Shadowless)", "Squirtle"),
        card([nm({ price: 180, d7: -40 }, "Holofoil")], "Shadowless Promos", "Squirtle"),
        card([nm({ price: 900, d7: 40 }, "1st Edition Holofoil")], "Base Set", "Charizard"),
        card([nm({ price: 300, d7: 40 }, "Unlimited Holofoil")], "Base Set", "Charizard"),
        card([nm({ price: 200, d7: 40 }, "1st Edition")], "Fossil", "Gengar"),
    ]);
    assert.deepEqual(rows.map(row => `${row.base.set}|${row.base.printing}`), ["Base Set|Unlimited Holofoil", "Fossil|1st Edition"]);
});

test("drops outliers: starting prices under the floor and rises over 500%", () => {
    const wide = { avg: 100, min: 1, max: 1000 };
    const [cheapStart] = candidates([card([nm({ price: 24, d7: 400, range: wide })])]); // previous $4.80
    assert.equal(moverFor(cheapStart!, "7d"), null);
    const [underTen] = candidates([card([nm({ price: 20.66, d7: 131.3, range: { avg: 14, min: 8, max: 21 } })])]); // Latios: from $8.93
    assert.equal(moverFor(underTen!, "7d"), null, "starts under $10");
    const [underFloor] = candidates([card([nm({ price: 29.46, d7: 46.6, range: { avg: 24, min: 19, max: 30 } })])]); // from $20.10 stays
    assert.ok(moverFor(underFloor!, "7d"));
    const [justUnder] = candidates([card([nm({ price: 29.46, d7: 48, range: { avg: 24, min: 19, max: 30 } })])]); // from $19.91
    assert.equal(moverFor(justUnder!, "7d"), null, "both ends must clear $20");
    const [huge] = candidates([card([nm({ price: 2000, d7: 41566.67, range: wide })])]);
    assert.equal(moverFor(huge!, "7d"), null);
    const [atCap] = candidates([card([nm({ price: 600, d7: 500, range: { avg: 60, min: 50, max: 600 } })])]);
    assert.ok(moverFor(atCap!, "7d"), "exactly +500% stays when the range backs it");
    const [flat] = candidates([card([nm({ price: 60, d7: 0 })])]);
    assert.equal(moverFor(flat!, "7d"), null, "no move, no row");
});

test("moves bigger than 50% either way need 5 sales in 7 days", () => {
    const range = { avg: 70, min: 30, max: 120 };
    const [thin] = candidates([card([nm({ price: 100, d7: 60, s7: 4, range })])]);
    assert.equal(moverFor(thin!, "7d"), null);
    const [busy5] = candidates([card([nm({ price: 100, d7: 60, s7: 5, range })])]);
    assert.ok(moverFor(busy5!, "7d"));
    const [thinDrop] = candidates([card([nm({ price: 40, d30: -60, s7: 3, s30: 20, range: { avg: 70, min: 35, max: 110 } })])]);
    assert.equal(moverFor(thinDrop!, "30d"), null, "−60% on 3 weekly sales");
    const [small] = candidates([card([nm({ price: 100, d7: 50, s7: 3, range })])]);
    assert.ok(moverFor(small!, "7d"), "exactly 50% needs no extra sales");
});

test("drops a row whose starting price sits outside the 30-day range or over 2x off its average", () => {
    // M Charizard EX: $17.84 -> $103.49 is out on both counts; use a starting price above the floor.
    const [outside] = candidates([card([nm({ price: 103.49, d30: 200, range: { avg: 95, min: 60, max: 110 } })])]); // from $34.50
    assert.equal(moverFor(outside!, "30d"), null, "below the 30-day low");
    const [farFromAvg] = candidates([card([nm({ price: 120, d7: 300, range: { avg: 100, min: 20, max: 130 } })])]); // from $30, avg $100
    assert.equal(moverFor(farFromAvg!, "7d"), null, "more than 2x under the average");
    const [highStart] = candidates([card([nm({ price: 40, d7: -50, range: { avg: 38, min: 30, max: 90 } })])]); // from $80, avg $38
    assert.equal(moverFor(highStart!, "7d"), null, "more than 2x over the average");
    const [fits] = candidates([card([nm({ price: 120, d7: 20, range: { avg: 110, min: 95, max: 125 } })])]); // from $100
    assert.ok(moverFor(fits!, "7d"));
    const [noRange] = candidates([card([{ ...nm({ price: 120, d7: 20 }), markets: [{ price: 120, change_24h_pct: 0,
        periods: { "7d": { change_pct: 20, sales_count: 10 }, "30d": { change_pct: 0, sales_count: 30 } } }] }])]);
    assert.equal(moverFor(noRange!, "7d"), null, "no 30-day range, no row");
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
        assert.ok(row.price >= 20 && row.previousPrice >= 20 && row.changePct <= 500);
    }
    // The +41,566% Friends in Sinnoh record never reaches a list.
    assert.ok(!all.some(row => row.name.startsWith("Friends in Sinnoh")));
});

test("every row carries the card's moves in all windows and its 30-day range for the details panel", () => {
    const [one] = candidates([card([nm({ price: 50, d24: 2.5, d7: 10, d30: 25, range: { avg: 45, min: 38, max: 52 } })])]);
    assert.deepEqual(one!.base.moves, { "24h": 2.5, "7d": 10, "30d": 25 });
    assert.deepEqual(one!.base.range30, { low: 38, high: 52, avg: 45 });
});

test("when a whole scan's weekly counts are far too low, 30-day sales decide, and the weekly rule returns with the counts", () => {
    const market = (s7: number) => Array.from({ length: 500 }, () => card([nm({ price: 50, d24: 0, s7, s30: 30 })]));
    const cards = (s7: number) => [...market(s7),
        card([nm({ price: 50, d24: 5, s7: 0, s30: 12 })], "Set", "Busy month"), card([nm({ price: 50, d24: 6, s7: 0, s30: 11 })], "Set", "Thin month"),
        card([nm({ price: 100, d24: 60, s7: 0, s30: 20 })], "Set", "Big jump, few sales"), card([nm({ price: 100, d24: 60, s7: 0, s30: 21 })], "Set", "Big jump, busy"),
        card([nm({ price: 50, d24: 4, s7: 3, s30: 12 })], "Set", "Busy week")];
    const names = (s7: number) => rankMovers(cards(s7))["24h-up"].map(row => [row.name, row.weekLow ?? false]);
    assert.deepEqual(names(3), [["Big jump, busy", true], ["Busy month", true], ["Busy week", true]]);
    assert.deepEqual(names(4), [["Busy week", false]], "just over half an even week's sales is an ordinary quiet week");
    assert.equal(weekCountsLow(candidates(cards(0)).slice(0, 499)), false, "a few cards say nothing about the market");
});

test("all conditions holds sales weights fixed, ignores other prints and rejects incomplete history", () => {
    const worn = variant("Lightly Played", "Holofoil", { price: 20, s7: 4, s30: 10, d24: 0, d7: -20, d30: -20 });
    const clean = nm({ price: 60, d24: 20, d7: 0, d30: 0 });
    const lists = mixedLists([card([clean, worn, nm({ price: 100 }, "Reverse"), nm({ price: 500 }, "Holofoil", { language: "Japanese" })])]);
    const [row] = lists["24h-up"];
    assert.deepEqual([row?.price, row?.previousPrice, row?.sales30d, row?.allConditions], [50, 42.5, 40, true]);
    assert.equal(lists["7d-down"][0]?.previousPrice, 51.25);
    assert.equal(lists["30d-down"][0]?.changePct, -2.44);
    assert.equal(mixedLists([card([clean, variant("Damaged", "Holofoil", { price: 20, ...busy, d24: null })])])["24h-up"].length, 0);
});
test("raw condition lists use their own sales, change windows and printing", () => {
    const cards = [card([nm({ price: 150, d24: 4 }),
        ...["Lightly Played", "Moderately Played", "Heavily Played", "Damaged"].map((name, i) =>
            variant(name, "Holofoil", { price: 100 - i * 10, d24: 10 + i, d7: -5 - i, d30: 3 + i, ...busy })),
        variant("Lightly Played", "Normal", { price: 130, d24: 20, s7: 1, s30: 1 }),
        variant("Lightly Played", "Reverse", { price: 110, d24: 25, ...busy }, { language: "Japanese" }),
        variant("Damaged", "Reverse", { price: 120, d24: 25, ...busy }, { grading: "PSA" }),
    ])];
    const lists = conditionLists(cards);
    for (const [i, code] of ["LP", "MP", "HP", "DMG"].entries()) {
        const side = lists[code];
        assert.deepEqual(side["24h-up"].map(r => [r.condition, r.printing, r.price, r.changePct]),
            [[code, "Holofoil", 100 - i * 10, 10 + i]]);
        assert.equal(side["7d-down"][0].changePct, -5 - i);
        assert.equal(side["30d-up"][0].changePct, 3 + i);
    }
    assert.equal(rankMovers(cards)["24h-up"][0].price, 150);
    assert.equal(conditionLists([card([nm({ price: 50 }), variant("Lightly Played", "Holofoil", { price: 75, ...busy, d24: 10 })])]).LP["24h-up"].length, 0);
});
