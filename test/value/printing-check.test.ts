import test from "node:test";
import assert from "node:assert/strict";
import type { CardPrinting, SoldSale } from "../../shared/market-value.ts";
import { checkSales, identityProblem } from "../../server/value/clean.ts";
import { printingMismatch } from "../../server/value/printing-check.ts";

const card = (name: string, number: string, set: string, finish: CardPrinting["finish"] = "holo", edition: CardPrinting["edition"] = null): CardPrinting =>
    ({ catalogId: "pkmnprices-1", cardId: 1, name, number, set, finish, edition, variant: "Holofoil", image: null });
const cases = (printing: CardPrinting, titles: Record<string, ReturnType<typeof printingMismatch>>) => {
    for (const [title, expected] of Object.entries(titles)) assert.equal(printingMismatch(title, printing), expected, title);
};

test("a tournament deck copy is not the original card", () => {
    cases(card("Rayquaza ex", "97/97", "Dragon"), {
        "Rayquaza ex 97/97 World Championships Deck 2004 NM": "world-championships",
        "Rayquaza ex 97/97 Worlds 2004 English": "world-championships",
        "Rayquaza ex 97/97 EX Dragon Ultra Rare Holo NM": null,
    });
    cases(card("Championship Arena", "28", "Nintendo Promos"), { "Championship Arena 28 Nintendo Black Star Promo": null });
});

test("anniversary reprints are kept apart from the original and from each other", () => {
    cases(card("Zekrom (114 Full Art)", "114/114", "Black and White"), {
        "Zekrom 114/114 Full Art Celebrations Classic Collection NM": "anniversary-reprint",
        "Zekrom 114/114 Black & White 25th Anniversary": "anniversary-reprint",
        "Zekrom 114/114 Full Art Holo EN 2021": "later-print",
        "Zekrom 114/114 Black & White Full Art 2011": null,
    });
    cases(card("Charizard", "4/102", "Celebrations: Classic Collection"), {
        "Charizard 4/102 Celebrations Classic Collection 2021 NM": null,
        "Charizard 4/102 25th Anniversary Celebrations": null,
        "Charizard 4/102 30th Celebration Classic Collection": "anniversary-reprint",
        "Charizard Holofoil [30C - 4/102] NM": "anniversary-reprint",
    });
    cases(card("Charizard", "4/102", "ME: 30th Celebration Classic Collection"), {
        "Charizard 4/102 30th Celebration Classic Collection 2026": null,
        "2021 Celebrations Charizard 4/102 Classic Collection": "anniversary-reprint",
    });
    // A set of 2026 is often sold as from the anniversary year.
    // A promo of the anniversary set itself, and a new card its seller ties to the anniversary year.
    cases(card("Pikachu V", "SWSH145", "SWSH Promos"), { "Pikachu V SWSH145 Celebrations 25th Anniversary Promo": null });
    cases(card("Sylveon ex", "156/131", "SV: Prismatic Evolutions"), { "Sylveon ex 156/131 30TH Anniversary SIR Holo": null });
    cases(card("Lucario", "6/015", "McDonald's Promos 2026"), { "Lucario 006/015 Pokémon TCG 30th McDonald's Promo LP": null });
});

test("a year after the first eras is a later print, unless it only dates the grading or the sale", () => {
    cases(card("Charizard", "4/102", "Base Set"), {
        "Base Set Charizard 4/102 Holo English 2022": "later-print",
        "Charizard 4/102 Base Set Holo bought in 2019": null,
        "1999 Charizard 4/102 Base Set Holo Unlimited": null,
    });
});

test("only a plain denial of the finish counts, not a seller form's \"Holo Rare\"", () => {
    cases(card("Kabutops", "9/62", "Fossil"), { "Kabutops 9/62 Fossil Rare Non-Holo 1999": "finish", "Kabutops 9/62 Fossil no holo bleed": null, "Kabutops 9/62 Fossil Holo": null });
    cases(card("Gengar", "20/62", "Fossil", "non-holo"), { "Gengar 20/62 Fossil Holo Rare Unlimited English 1999": null });
    cases(card("Eevee ex", "167/131", "SV: Prismatic Evolutions"), { "Eevee ex 167/131 Prismatic Evolutions Non-Foil NM": null });
});

test("another set counts only when the title doesn't give this card's number or set", () => {
    cases(card("Dragonite", "4/62", "Fossil"), { "Dragonite holo Skyridge": "another-set", "Dragonite 4/62 base set holo": null });
    // A catalog's name for deck-only cards, printed on none of them, so "Base Set" names no other set there.
    cases(card("Ninetales", "12/102", "Deck Exclusives"), { "Ninetales 12 Base Set holo": null, "Ninetales 12 Base Set 2 holo": "another-set", "Ninetales 12 Jungle holo": "another-set" });
    cases(card("Espeon & Deoxys GX", "SM240", "SM Promos"), { "Espeon & Deoxys GX SM240 Tag Team Promo": null });
    cases(card("Mew", "XY110", "XY Promos"), { "Mew XY110 Generations Full Art Black Star Promo": null });
    cases(card("Chansey", "3/130", "Base Set 2"), { "2000 Pokemon Game Base Set II #3 Chansey Holo": null });
});

test("stamped, patterned and misprinted copies are special printings", () => {
    cases(card("Pikachu", "58/102", "Base Set", "non-holo"), { "Pikachu 58/102 E3 Promo": "stamped", "Pikachu 58/102 Heavy Play Pokemon Card": null });
    cases(card("Charizard", "4/102", "Celebrations: Classic Collection"), { "Charizard 4/102 Cosmos Holo Celebrations Classic Collection": "foil-pattern" });
    cases(card("Heracross", "6/111", "Neo Genesis"), { "Heracross 6/111 Neo Genesis Cosmos Holo": null });
    cases(card("Charizard ex", "199/165", "SV: Scarlet & Violet 151"), { "Charizard ex INSUFFICIENT INK 199/165": "print-error" });
});

test("language codes and Japanese set codes, but not everyday words in capitals", () => {
    cases(card("Charizard", "4/102", "Base Set"), { "Base Set Charizard Holo Rare 4/102 ES 1999": "language", "Charizard 4/102 Base Set MUST READ IT ALL": null, "CHARIZARD 4/102 BASE SET HOLO GET IT": null });
    cases(card("Squirtle", "170/165", "SV: Scarlet & Violet 151"), { "Squirtle 170/165 SV2a 151 NM": "language", "Squirtle 170/165 SV 151 NM": null });
});

test("two cards in one sale, but not a case with a Pokemon on it", () => {
    cases(card("Charizard ex", "199/165", "SV: Scarlet & Violet 151"), { "Pokémon 151 Charizard ex 199/165 + Charmander & Charmeleon Set": "several-cards" });
    cases(card("Lugia", "9/111", "Neo Genesis"), { "Lugia 9/111 Neo Genesis Holo + Pikachu Hard Case": null });
});

test("small graders and altered copies", () => {
    cases(card("Moltres", "12/62", "Fossil"), { "Moltres 12/62 Fossil Holo CMG 7.5": "small-grader", "Moltres 12/62 Fossil Holo CHC 9.5 Mint": "small-grader" });
    cases(card("Blastoise", "2/102", "Base Set"), { "Blastoise 2/102 Holo Repaired": "altered", "Blastoise 2/102 Gold Foil Card": "altered", "Blastoise Base Set PSA AUTHENTIC": "small-grader" });
    cases(card("Mew ex", "205/165", "SV: Scarlet & Violet 151"), { "Mew ex 205/165 151 Hyper Rare Gold Card": null });
});

test("the answer is the same at any price: only the words count", () => {
    assert.equal(printingMismatch.length, 2);
});

test("a card with \"Reverse\" in its name isn't read as a reverse holo", () => {
    const valley = card("Reverse Valley", "110/122", "XY - BREAKpoint", "non-holo");
    const sale = (title: string): SoldSale => ({ id: 1, title, price: 10, currency: "USD", soldOn: "2026-09-19", saleType: "fixed_price", sellerCountry: "US",
        grader: null, grade: null, qualifier: null, variant: "Normal", attribution: "exact", itemId: "1", url: null });
    assert.equal(identityProblem(sale("Reverse Valley 110/122 BREAKpoint NM"), valley, { kind: "raw", condition: "NM" }), null);
    assert.equal(identityProblem(sale("Reverse Valley 110/122 BREAKpoint Reverse Holo NM"), valley, { kind: "raw", condition: "NM" }), "wrong-card");
});

test("a left out sale keeps the exact mismatch beside its reason", () => {
    const sale = (id: number, title: string, variant: string | null = "Holofoil"): SoldSale => ({ id, title, price: 10, currency: "USD", soldOn: "2026-09-19", saleType: "fixed_price", sellerCountry: "US",
        grader: null, grade: null, qualifier: null, variant, attribution: "exact", itemId: String(id), url: null });
    const checked = checkSales([
        sale(1, "Rayquaza ex 97/97 World Championships Deck 2004 NM"), sale(2, "Rayquaza ex 97/97 Dragon NM"), sale(3, "Rayquaza ex 96/97 Dragon NM"),
        sale(4, "Rayquaza ex 97/97 Dragon 1st Edition NM"), sale(5, "Rayquaza ex 97/97 Dragon IT holo NM"),
    ], card("Rayquaza ex", "97/97", "Dragon"), { kind: "raw", condition: "NM" });
    assert.deepEqual(new Map(checked.map(({ id, reason, mismatch }) => [id, [reason, mismatch]])), new Map([
        [1, ["wrong-card", "world-championships"]], [2, [null, undefined]], [3, ["wrong-card", "another-number"]],
        [4, ["wrong-card", "another-edition"]], [5, ["other-language", "language"]],
    ]));
});

test("a slab's own half grade is no mismatch when slabs of that grade are priced", () => {
    const slab: SoldSale = { id: 1, title: "Lugia 9/111 Neo Genesis Holo CGC 8.5", price: 10, currency: "USD", soldOn: "2026-09-19", saleType: "fixed_price", sellerCountry: "US",
        grader: "CGC", grade: "8.5", qualifier: null, variant: "Holofoil", attribution: "exact", itemId: "1", url: null };
    assert.equal(identityProblem(slab, card("Lugia", "9/111", "Neo Genesis"), { kind: "graded", grader: "CGC", grade: "8.5", qualifier: null }), null);
});
