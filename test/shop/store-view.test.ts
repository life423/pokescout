import { test } from "node:test";
import assert from "node:assert/strict";
import { ago, offerView, parseDollars } from "../../client/src/components/shop/store-view.ts";
import { offerPricesFrom, suggestOffer } from "../../shared/shop/offer.ts";
import { NOW, scenarios } from "./fixtures.ts";

test("a typed shop price is dollars above zero with at most two decimals", () => {
    assert.equal(parseDollars("45"), 4500);
    assert.equal(parseDollars("$1,250"), 125000);
    assert.equal(parseDollars(" 45.5 "), 4550);
    assert.equal(parseDollars("0.99"), 99);
    for (const bad of ["", "0", "0.00", "abc", "4.567", "-5", "1e3", "."]) assert.equal(parseDollars(bad), null, bad);
});

const view = (shop: number | null) => {
    const result = suggestOffer({ ...offerPricesFrom(scenarios.instant()), shopPriceCents: shop });
    assert.ok(result.ok);
    return offerView(result.offer, "NM");
};

test("one verdict line, one big number, and a sentence that matches them", () => {
    assert.deepEqual(view(null), { line: null, tone: "neutral", bigLabel: "Open at", bigCents: 17000, mostCents: 20000, sentence: "$170 is 15% under the $200 Pokescout price. Type the shop's price for a verdict." });
    assert.equal(view(16000).line, "Buy it");
    assert.equal(view(16000).bigCents, 16000);
    assert.equal(view(19000).line, "Fair to pay");
    assert.equal(view(19000).sentence, "The shop's $190 is already under the Pokescout price, so paying it is fair if they won't come down.");
    assert.equal(view(22000).line, "Counter");
    assert.equal(view(22000).sentence, "$170 is 15% under the $200 Pokescout price. The shop is asking $220, 10% more.");
    const walk = view(30000);
    assert.deepEqual([walk.line, walk.tone, walk.bigLabel, walk.bigCents], ["Walk away", "stop", "Worth at most", 20000]);
});

test("check times read the way people say them", () => {
    const now = Date.parse(NOW);
    assert.equal(ago(new Date(now - 20_000).toISOString(), now), "just now");
    assert.equal(ago(new Date(now - 2 * 60_000).toISOString(), now), "2 min ago");
    assert.equal(ago(new Date(now - 200 * 60_000).toISOString(), now), "3 hours ago");
});
