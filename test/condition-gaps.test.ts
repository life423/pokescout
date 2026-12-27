import assert from "node:assert/strict";
import test from "node:test";
import { joinOtherConditions, otherConditionsPrice, type GapModel, type GapTraits } from "../shared/condition-gaps.ts";

// A made-up model: every condition sells for `share` of the one above it, on every card, and cards stray from that by `stray`.
const share = 0.7, prices = 3, effects = 2 + 1 + 3 + 1 + 2 + prices, size = effects * 4 + 4;
const encode = (values: number[]) => Buffer.from(new Float32Array(values).buffer).toString("base64");
const steps = (value: number) => [0, 1, 2, 3, 4].map(i => [0, 1, 2, 3, 4].map(j => value * Math.min(i, j)));
const model = (stray: number): GapModel => ({
    sets: ["A set"], rarities: ["Rare"], years: [2000, 2001], firstPrice: 0, priceStep: 2, prices,
    unknown: { set: steps(0.01), fin: steps(0.01), rar: steps(0.01), year: steps(0.01) }, own: steps(stray),
    mean: encode([...Array(effects * 4).fill(0), ...[1, 2, 3, 4].map(place => place * Math.log(share))]),
    spread: encode(Array(size * (size + 1) / 2).fill(0)), soldOlder: 0.16, soldModern: 0.04, floor: 0.0001,
});
const card: GapTraits = { modern: false, set: "A set", year: 2000, finish: "holo", rarity: "Rare" };
const near = (actual: number, expected: number, off = 0.01) => assert.ok(Math.abs(actual / expected - 1) < off, `${actual} should be about ${expected}`);

test("a condition with no sales is priced from the others by the usual gap", () => {
    near(otherConditionsPrice(model(0.01), card, { NM: { price: 100, sales: 5 } }, "LP")!.price, 70);
    near(otherConditionsPrice(model(0.01), card, { DMG: { price: 100, sales: 5 } }, "NM")!.price, 100 / share ** 4);
});

test("a card's own sales bend its gaps, more the more of them there are", () => {
    // This card barely loses value: LP sells for as much as NM.
    const dmg = (sales: number) => otherConditionsPrice(model(0.05), card, { NM: { price: 100, sales }, HP: { price: 100, sales } }, "DMG")!.price;
    assert.ok(dmg(1) > 100 * share ** 4 && dmg(20) > dmg(1));
    assert.ok(dmg(20) < 100);
});

test("the condition's own sales never vouch for it twice", () => {
    const others = { NM: { price: 100, sales: 4 }, MP: { price: 60, sales: 4 } };
    const without = otherConditionsPrice(model(0.01), card, others, "LP")!, withOwn = otherConditionsPrice(model(0.01), card, { ...others, LP: { price: 500, sales: 1 } }, "LP")!;
    near(withOwn.price, without.price);
});

test("nothing to say without another condition's sales", () => {
    assert.equal(otherConditionsPrice(model(0.01), card, {}, "LP"), null);
    assert.equal(otherConditionsPrice(model(0.01), card, { LP: { price: 50, sales: 9 } }, "LP"), null);
    assert.equal(joinOtherConditions(50, 3, null), 50);
});

test("a nearer condition and more sales are worth more, and a trait never seen is worth less", () => {
    const worth = (own: Parameters<typeof otherConditionsPrice>[2], traits = card) => otherConditionsPrice(model(0.02), traits, own, "LP")!.worth;
    assert.ok(worth({ NM: { price: 100, sales: 3 } }) > worth({ DMG: { price: 30, sales: 3 } }));
    assert.ok(worth({ NM: { price: 100, sales: 9 } }) > worth({ NM: { price: 100, sales: 2 } }));
    assert.ok(worth({ NM: { price: 100, sales: 3 } }) > worth({ NM: { price: 100, sales: 3 } }, { ...card, set: "Another set", rarity: null }));
});

test("the joined price lies between the two and leans on the one worth more", () => {
    const joined = joinOtherConditions(100, 1, { price: 50, worth: 3 });
    near(joined, Math.exp((Math.log(100) + 3 * Math.log(50)) / 4), 1e-9);
    assert.ok(joinOtherConditions(100, 50, { price: 50, worth: 1 }) > 98);
});

test("years outside the learned ones and odd prices still get an answer", () => {
    for (const year of [1990, 2050, null]) for (const price of [0.05, 90_000]) assert.ok(otherConditionsPrice(model(0.01), { ...card, year }, { NM: { price, sales: 2 } }, "HP")!.price > 0);
});
