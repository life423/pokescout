import { test } from "node:test";
import assert from "node:assert/strict";
import { checkSales, identityProblem, needsRead } from "../../server/value/clean.ts";
import { matchListings } from "../../server/flips/match.ts";
import type { CardPrinting, SoldSale } from "../../shared/market-value.ts";
import { pokescoutPrice } from "../../shared/pokescout-price.ts";
import { salesToPrice } from "../../shared/sale-price.ts";

const raw = { kind: "raw", condition: "NM" } as const;
const rayquaza: CardPrinting = { catalogId: "test-1", cardId: 1, name: "Rayquaza ex", number: "97/97",
    set: "Dragon", finish: "holo", edition: null, variant: "Holofoil", image: null };
const zekrom = { ...rayquaza, name: "Zekrom", number: "114/114", set: "Black and White" };
function sale(title: string, id = 1, price = 100): SoldSale {
    return { id, title, price, currency: "USD", soldOn: "2026-09-19", saleType: "fixed_price",
        sellerCountry: "US", grader: null, grade: null, qualifier: null, variant: "Holofoil",
        attribution: "exact", itemId: String(id), url: null };
}

test("a World Championships deck copy cannot change Dragon Rayquaza ex's price, even with exact attribution", () => {
    const checked = checkSales([
        { ...sale("Rayquaza ex 97/97 Dragon NM", 1, 1215), saleType: null },
        { ...sale("Rayquaza ex 97/97 NM", 2, 611), saleType: "auction" },
        sale("Rayquaza ex 97/97 World Championships Deck 2004 NM", 3, 156.20),
    ], rayquaza, raw);
    const deck = checked.find(s => s.id === 3)!;
    assert.deepEqual([deck.reason, deck.counted, deck.graph], ["wrong-card", false, false]);
    const quote = pokescoutPrice(raw, salesToPrice(checked), "2026-09-23", null);
    assert.deepEqual([quote?.salesUsed, quote?.price], [2, 913]);
});

test("explicit reprints are excluded before title reads, at every price, for raw copies and slabs", () => {
    const slab = { kind: "graded", grader: "PSA", grade: "8", qualifier: null } as const;
    for (const [card, markers] of [
        [rayquaza, ["World Championship", "2004 World-Championships Deck", "Championship Deck", "WCD", "not graded WCD"]],
        [zekrom, ["Celebrations Classic Collection 25th", "25th Anniversary", "Black & White 2011 25th", "Classic Collection", "Classic Coll.", "CCC"]],
    ] as const) {
        for (const marker of markers) {
            const title = [card.name, card.number, marker].join(" ");
            const row = sale(title);
            assert.deepEqual(needsRead([row], card, raw), [], title);
            assert.equal(identityProblem({ ...row, price: 10000 }, card, raw), "wrong-card", title);
            assert.equal(identityProblem({ ...row, grader: "PSA", grade: "8" }, card, slab), "wrong-card", title);
        }
    }
});

test("matching sets keep their own sales, and denials and ambiguous wording do not exclude originals", () => {
    const check = (set: string, marker: string) => identityProblem(sale("Zekrom 114/114 " + marker), { ...zekrom, set }, raw);
    for (const marker of ["not a 2004 World Championship Deck", "non-WCD", "NOT Celebrations: Classic Collection", "not 25th Anniversary", "WC", "2011", "anniversary gift"])
        assert.equal(check(zekrom.set, marker), null, marker);
    const classic = "Celebrations: Classic Collection", thirty = "ME: 30th Celebration Classic Collection", world = "World Championship Decks";
    assert.equal(check(classic, "Celebrations 25th Anniversary"), null);
    assert.equal(check(thirty, "30th Celebration Classic Collection"), null);
    assert.equal(check(world, "World Championships Deck 2004"), null);
    assert.equal(check(classic, "30th Celebration"), "wrong-card");
    assert.equal(check(thirty, "25th Anniversary"), "wrong-card");
    assert.equal(check(thirty, "30th Anniversary - not 25th"), null);
    assert.equal(check(world, "non-WCD"), "wrong-card");
    assert.equal(check(classic, "World Championships"), "wrong-card");
    assert.equal(check(zekrom.set, "not WCD, Celebrations"), "wrong-card");
});

test("a seller mentioning the anniversary or tournament does not make an unrelated card a reprint", () => {
    for (const [name, number, set, title] of [
        ["Pikachu ex", "238/191", "SV08: Surging Sparks", "Pokémon TCG Pikachu ex 238/191 Sv08 Surging Sparks SIR Holo 30th Anniversary"],
        ["Sylveon ex", "156/131", "SV: Prismatic Evolutions", "The Pokémon Company Sylveon ex 156/131 30TH Anniversary SIR Holo-Fast Ship"],
        ["Pikachu V", "SWSH145", "SWSH: Sword & Shield Promo Cards", "Pikachu V SWSH145 Celebrations 25th Anniversary Black Star Promo NM"],
        ["Champions Festival", "XY91", "XY Promos", "Champions Festival XY91 World Championships Promo 2015"],
        ["Mewtwo", "10/102", "Base Set", "Mewtwo 10/102 Base Set Holo, perfect for Pokemon 30th anniversary"],
        ["Charizard", "4/102", "Base Set", "Charizard 4/102 perfect for Pokémon 30th anniversary"],
        ["Zekrom", "114/114", "Black and White", "Zekrom 114/114 30th Anniversary"],
    ] as const) {
        assert.equal(identityProblem(sale(title), { ...rayquaza, name, number, set }, raw), null, title);
    }
});

test("a matching Classic Collection name and printed number still rule out original copies", () => {
    for (const [name, number, set, marker] of [
        ["Pikachu (Red Cheeks)", "058/102", "Base Set (Shadowless)", "30th Anniversary"],
        ["Zekrom (114 Full Art)", "114/114", "Black and White", "25th Anniversary"],
        ["Gengar (Prime)", "94/102", "Triumphant", "30th Celebration"],
        ["Misty", "18/132", "Gym Heroes", "30th"],
        ["Shining Celebi", "106/105", "Neo Destiny", "30th Anniversary"],
        ["Charizard", "4/102", "Base Set", "Celebrations Classic Collection"],
    ] as const) {
        const row = sale([name, number, marker].join(" "));
        assert.equal(identityProblem(row, { ...rayquaza, name, number, set }, raw), "wrong-card", row.title);
    }
});

test("a card whose name and number a Classic Collection card also has is left out when only the anniversary is named, and so is one that names the collection", () => {
    for (const [name, number, set, marker] of [
        ["Charizard", "4/130", "Base Set 2", "30th Anniversary"],
        ["Metagross", "11/113", "Delta Species", "Classic Collection"],
    ] as const) assert.equal(identityProblem(sale([name, number, marker].join(" ")), { ...rayquaza, name, number, set }, raw), "wrong-card", name);
});

test("Flip rejects a deck copy as Check value does, and keeps an original its seller ties to an anniversary it had no reprint in", () => {
    const items = ["NM", "anniversary NM", "WCD NM"].map((suffix, index) => ({
        itemId: "v1|20000000000" + index + "|0", title: "Rayquaza ex 97/97 Dragon " + suffix,
        price: { currency: "USD", value: "100" }, buyingOptions: ["FIXED_PRICE"],
    }));
    const matched = matchListings(items, [{ printing: rayquaza, guide: { NM: 100 } }], { kind: "raw" }, new Date("2026-09-23"), () => 0);
    assert.deepEqual(matched.map(m => m.listing.itemId), [items[1]!.itemId, items[0]!.itemId]);
});
