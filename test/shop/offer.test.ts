import { test } from "node:test";
import assert from "node:assert/strict";
import { OFFER_TUNING, counterLimit, counterShare, offerPricesFrom, priceCard, suggestOffer, type OfferInput, type ShopOffer } from "../../shared/shop/offer.ts";
import { compare, photo, raw, scenarios } from "./fixtures.ts";
import type { ShopComparison } from "../../shared/shop/compare.ts";

function offer(comparison: ShopComparison, extra: Partial<OfferInput> = {}): ShopOffer {
    const result = suggestOffer({ ...offerPricesFrom(comparison), ...extra });
    assert.ok(result.ok, "expected an offer");
    return result.offer;
}
const factor = (o: ShopOffer, key: string) => o.factors.find(f => f.key === key)?.basisPoints ?? 0;

test("instant: straight from the Pokescout price, with nothing added for an eBay check not yet run", () => {
    const o = offer(scenarios.instant(), { shopPriceCents: 22000 });
    assert.equal(o.walkAwayCents, 20000);
    assert.equal(o.walkAwayFrom, "pokescout");
    assert.equal(o.discountBasisPoints, 1300);
    assert.equal(o.openingCents, 17000);
    assert.equal(o.verdict, "counter");
    assert.equal(o.headline, "Counter at $170. Don't go above $200.");
    assert.deepEqual(o.reasons, [
        "Most to pay $200, the Pokescout price.",
        "Open 13% under that: 10% for a fair bargain, 3% because condition came from one photo.",
        "The shop asks $20 more than that.",
    ]);
});

test("after the eBay check: the cheaper checked copy sets the most to pay", () => {
    const o = offer(scenarios.store(), { shopPriceCents: 21000 });
    assert.equal(o.walkAwayCents, 18000);
    assert.equal(o.walkAwayFrom, "buy-now");
    assert.equal(o.discountBasisPoints, 1900);
    assert.equal(o.openingCents, 14500);
    assert.equal(o.headline, "Counter at $145. Don't go above $180.");
    assert.deepEqual(o.reasons, [
        "Most to pay $180: the cheapest checked NM copy costs that delivered, under the $200 Pokescout price.",
        "Open 19% under that: 10% for a fair bargain, 3% because condition came from one photo, 6% because the Pokescout price and eBay differ by $20.",
        "The shop asks $30 more than that.",
    ]);
});

test("between the opening and the most to pay: offer the opening, and say paying the sticker is fair", () => {
    const o = offer(scenarios.store(), { shopPriceCents: 16000 });
    assert.equal(o.verdict, "fair");
    assert.equal(o.openingCents, 14500);
    assert.equal(o.headline, "Offer $145. $160 is already under the cheapest checked copy on eBay, so paying it is fair.");
    assert.ok(!o.headline.includes("Don't go above"));
    assert.equal(offer(scenarios.store(), { shopPriceCents: 18000 }).headline, "Offer $145. $180 is the same as the cheapest checked copy on eBay, so paying it is fair.");
    assert.equal(offer(scenarios.instant(), { shopPriceCents: 19000 }).headline, "Offer $170. $190 is already under the Pokescout price, so paying it is fair.");
});

test("the shop's price is already at or under the opening: buy it, and never offer more than it asks", () => {
    const o = offer(scenarios.store(), { shopPriceCents: 14000 });
    assert.equal(o.verdict, "buy");
    assert.equal(o.headline, "Good price at $140. Buy it.");
    assert.equal(o.openingCents, 14000);
    assert.equal(o.reasons[0], "The shop's $140 is already at or under a fair opening of $145.");
    assert.equal(offer(scenarios.store(), { shopPriceCents: 14500 }).verdict, "buy", "exactly the opening is a good price");
});

test("a shop price of $0 or less is refused, never a 'good price'", () => {
    assert.throws(() => suggestOffer({ ...offerPricesFrom(scenarios.store()), shopPriceCents: 0 }), RangeError);
    assert.throws(() => suggestOffer({ ...offerPricesFrom(scenarios.store()), shopPriceCents: -1 }), RangeError);
    assert.throws(() => priceCard({ ...offerPricesFrom(scenarios.store()), reference: { cents: 0, estimated: false, salesUsed: 3 } }), RangeError);
});

test("the counter limit shrinks as cards get pricier: 50% to $20, 35% to $100, 25% to $500, 20% above", () => {
    assert.deepEqual([1500, 2000, 2001, 10000, 10001, 50000, 50001, 200000].map(c => counterShare(c)), [0.5, 0.5, 0.35, 0.35, 0.25, 0.25, 0.2, 0.2]);
    assert.equal(counterLimit(1000), 1500, "a $10 card stickered $15 still gets a counter");
    assert.equal(counterLimit(40000), 50000, "a $400 card stickered $500 still gets a counter");
    assert.equal(counterLimit(100000), 120000, "a $1,000 card stickered $1,250 is a walk-away");
});

test("verdict edges around the counter limit ($180 → up to $225)", () => {
    assert.equal(offer(scenarios.store(), { shopPriceCents: 18001 }).verdict, "counter");
    assert.equal(offer(scenarios.store(), { shopPriceCents: 22500 }).verdict, "counter");
    const walk = offer(scenarios.store(), { shopPriceCents: 22501 });
    assert.equal(walk.verdict, "walk-away");
    assert.equal(walk.headline, "Walk away at $225.01. A checked NM copy is $180 delivered on eBay.");
    const flat = { ...OFFER_TUNING, counter: [{ upTo: null, share: 0 }] };
    assert.equal(offer(scenarios.store(), { shopPriceCents: 18001, tuning: flat }).verdict, "walk-away");
});

test("no shop price yet: opening and most to pay only", () => {
    const o = offer(scenarios.store());
    assert.equal(o.verdict, "no-shop-price");
    assert.equal(o.headline, "Open at $145. Don't go above $180.");
    assert.equal(o.shopPriceCents, null);
});

test("stance moves only the opening: quick 5%, fair 10%, firm 15%", () => {
    const [quick, fair, firm] = (["quick", "fair", "firm"] as const).map(stance => offer(scenarios.store(), { stance }));
    assert.deepEqual([factor(quick!, "stance"), factor(fair!, "stance"), factor(firm!, "stance")], [500, 1000, 1500]);
    assert.deepEqual([quick!.openingCents, fair!.openingCents, firm!.openingCents], [15000, 14500, 13500]);
    assert.ok(quick!.walkAwayCents === fair!.walkAwayCents && fair!.walkAwayCents === firm!.walkAwayCents);
    assert.match(firm!.reasons[1]!, /15% to bargain firmly/);
});

test("condition: one photo adds 3%, an unsure range adds 5%, a slab label or the buyer's pick adds nothing", () => {
    assert.equal(factor(offer(scenarios.store()), "condition"), 300);
    assert.equal(factor(offer(scenarios.graded()), "condition"), 0);
    assert.equal(factor(offer(scenarios.typed()), "condition"), 0);
    const unsure = offer(scenarios.unsure(), { shopPriceCents: 24000 });
    assert.equal(factor(unsure, "condition"), 500);
    // Most to pay $138; 10 + 5 + 5 (a $12 gap on $150) = 20% → $110.40 → $110. $240 is past $172.50.
    assert.equal(unsure.walkAwayCents, 13800);
    assert.equal(unsure.openingCents, 11000);
    assert.equal(unsure.verdict, "walk-away");
    assert.equal(unsure.headline, "Walk away at $240. A checked LP copy is $138 delivered on eBay.");
    assert.equal(unsure.reasons[0], "The photo can't settle the condition, so the offer uses LP prices.");
});

test("thin numbers: few sales and few copies add up to the 8% cap", () => {
    const o = offer(scenarios.thin(), { shopPriceCents: 7500 });
    assert.equal(factor(o, "thin"), 800);
    assert.equal(o.walkAwayFrom, "pokescout");
    assert.equal(o.walkAwayCents, 6400);
    // 10 + 3 + 8 + 6 ($7 on $71) = 27% → $46.72 → $46.
    assert.equal(o.discountBasisPoints, 2700);
    assert.equal(o.openingCents, 4600);
    assert.equal(o.headline, "Counter at $46. Don't go above $64.");
    assert.equal(offer(scenarios.thin(), { shopPriceCents: 9700 }).headline, "Walk away at $97. The Pokescout price for NM is $64.");
    assert.deepEqual(o.reasons, [
        "Most to pay $64, the Pokescout price. The cheapest checked copy is $71 delivered.",
        "Open 27% under that: 10% for a fair bargain, 3% because condition came from one photo, 8% because few sales sit behind the Pokescout price and few copies are for sale on eBay, 6% because the Pokescout price and eBay differ by $7.",
        "The shop asks $11 more than that.",
        "Few sales sit behind the Pokescout price, so treat $64 as a rough guide.",
    ]);
});

test("checked and nothing for sale: the Pokescout price stands and the check's empty answer adds 3%", () => {
    const o = offer(scenarios.nocopy(), { shopPriceCents: 19000 });
    assert.equal(o.basis, "pokescout-only");
    assert.equal(factor(o, "thin"), 300);
    assert.equal(o.openingCents, 16500);
    assert.equal(o.verdict, "fair");
    assert.match(o.reasons[1]!, /3% because no checked copy is for sale on eBay/);
});

test("no Pokescout price: the offer rests on the eBay copy", () => {
    const result = suggestOffer({ ...offerPricesFrom(scenarios.store()), reference: null });
    assert.ok(result.ok);
    assert.equal(result.offer.basis, "buy-now-only");
    assert.equal(result.offer.reasons[0], "Most to pay $180, what the cheapest checked NM copy costs delivered.");
    assert.equal(factor(result.offer, "thin"), 600);
    assert.equal(factor(result.offer, "spread"), 0);
});

test("neither number, or Any condition: no offer", () => {
    assert.deepEqual(suggestOffer({ ...offerPricesFrom(scenarios.nocopy()), reference: null }),
        { ok: false, reason: "no-prices", headline: "No Pokescout price for NM yet, so there's no offer to suggest." });
    const any = suggestOffer(offerPricesFrom(compare(photo(raw("any")), null, null)));
    assert.equal(any.ok, false);
    assert.equal(!any.ok && any.reason, "any-condition");
});

test("the price gap adds 0.6 × the relative gap, rounded to a whole percent, up to 10%", () => {
    const base = offerPricesFrom(scenarios.store());
    const spread = (cents: number) => priceCard({ ...base, reference: { cents, estimated: false, salesUsed: 14 } })!.factors.find(f => f.key === "spread")?.basisPoints ?? 0;
    assert.equal(spread(18000), 0);
    assert.equal(spread(18100), 0, "a $1 gap on $181 is 0.3% after the weight, which rounds to nothing");
    assert.equal(spread(18300), 100);
    assert.equal(spread(20000), 600);
    assert.equal(spread(40000), 1000, "the cap holds it at 10%");
    assert.equal(priceCard({ ...base, reference: { cents: 12000, estimated: false, salesUsed: 14 } })!.walkAwayFrom, "pokescout");
    assert.equal(priceCard({ ...base, reference: { cents: 18000, estimated: false, salesUsed: 14 } })!.walkAwayFrom, "pokescout", "a tie stays with the Pokescout price");
});

test("the total discount is clamped to 5–30% and the clamp is explained", () => {
    const worst = priceCard({ bandLabel: "NM", doubt: "range", anyCondition: false, reference: { cents: 20000, estimated: true, salesUsed: 2 }, checked: true, buyNow: { itemCents: 9000, shippingCents: 0, importCents: 0, totalCents: 9000 }, copiesForSale: 1 }, { stance: "firm" })!;
    assert.equal(worst.discountBasisPoints, 3000, "15 + 5 + 8 + 10 = 38 → 30");
    assert.equal(worst.factors.at(-1)?.key, "max");
    assert.equal(worst.openingBeforeRoundingCents, 6300);
});

test("a weight tuned to 0 never shows up in the reasons", () => {
    const tuning = { ...OFFER_TUNING, stance: { ...OFFER_TUNING.stance, fair: 0 }, condition: { "one-photo": 0, range: 0 }, spread: { weight: 0, cap: 0.1 } };
    const o = offer(scenarios.store(), { tuning });
    assert.deepEqual(o.factors.map(f => f.key), ["min"]);
    assert.equal(o.reasons[1], "Open 5% under that: raised to the 5% minimum.");
});

test("bad settings are refused", () => {
    const prices = offerPricesFrom(scenarios.store());
    assert.throws(() => priceCard(prices, { tuning: { ...OFFER_TUNING, max: 1.5 } }), RangeError);
    assert.throws(() => priceCard(prices, { tuning: { ...OFFER_TUNING, min: 0.4 } }), RangeError);
    assert.throws(() => priceCard(prices, { tuning: { ...OFFER_TUNING, counter: [{ upTo: 100, share: 0.2 }] } }), RangeError);
    assert.throws(() => priceCard(prices, { tuning: { ...OFFER_TUNING, counter: [{ upTo: 500, share: 0.2 }, { upTo: 100, share: 0.1 }, { upTo: null, share: 0.1 }] } }), RangeError);
    assert.throws(() => priceCard(prices, { stance: "pushy" as "fair" }), RangeError);
    assert.throws(() => priceCard({ ...prices, buyNow: { itemCents: 100, shippingCents: 0, importCents: 0, totalCents: 90 } }), RangeError);
});

test("graded: a slab under the most to pay is a fair buy, with nothing added for condition", () => {
    const o = offer(scenarios.graded(), { shopPriceCents: 36000 });
    assert.equal(o.walkAwayCents, 38900);
    assert.equal(o.discountBasisPoints, 1300);
    assert.equal(o.openingCents, 33500);
    assert.equal(o.headline, "Offer $335. $360 is already under the cheapest checked copy on eBay, so paying it is fair.");
});
