import { test } from "node:test";
import assert from "node:assert/strict";
import { FLIP_COSTS, FLIP_TARGETS, roomFor, type FlipCosts, type FlipTargets, type ResaleRoom } from "../../shared/calculators/costs.ts";
import { daysToSell, flip as flipWithRoom, meetsTargets, mostToPay, offerPlan, purchaseCost, rankFlips, saleProceeds, sellingFee, type FlipInput } from "../../shared/calculators/flip.ts";

// Fixed round settings, so editing the defaults never moves these answers.
const COSTS: FlipCosts = { purchaseTaxRate: 0.0825, unquotedShippingCents: 1_000, feeRate: 0.1325, feeTierLimitCents: 750_000, feeRateAboveLimit: 0.0235,
    orderFeeCents: 40, smallOrderFeeCents: 30, smallOrderLimitCents: 1_000, buyerTaxRate: 0.08, promotedRate: 0, shipOutCents: { raw: 500, graded: 1_000 } };
const TARGETS: FlipTargets = { minProfitCents: 2_000, minReturn: 0.2, sellWithinDays: 90 };
const NO_ROOM: ResaleRoom = { firmSales: { raw: 10, graded: 5 }, firm: { raw: 0, graded: 0 }, thin: { raw: 0, graded: 0 } };
const flip = (input: FlipInput, costs: FlipCosts, targets: FlipTargets, room = NO_ROOM) => flipWithRoom(input, costs, targets, room);
const input = (changes: { copy?: Partial<FlipInput["copy"]>; resale?: Partial<FlipInput["resale"]>; otherAsksCents?: number[] } = {}): FlipInput => ({
    copy: { itemId: "1", itemCents: 10_000, shippingCents: 500, kind: "raw", acceptsOffers: false, ...changes.copy },
    resale: { cents: 20_000, source: "sample", sales: 30, windowDays: 30, ...changes.resale },
    otherAsksCents: changes.otherAsksCents,
});

test("eBay's fee covers the buyer's tax, changes above the tier limit and has a smaller flat part on small orders", () => {
    assert.equal(sellingFee(10_000, COSTS), 1_471);
    assert.equal(sellingFee(500, COSTS), 102);
    assert.equal(sellingFee(1_000_000, COSTS), 107_170);
    // $9.26 plus 8% tax passes $10, so the larger flat fee applies.
    assert.equal(sellingFee(925, COSTS), 132 + 30);
    assert.equal(sellingFee(926, COSTS), 133 + 40);
});

test("a fee that lands on half a cent rounds up once", () => {
    // $157.50 x 1.10 x 10% + $0.40 is exactly $17.725.
    assert.equal(sellingFee(15_750, { ...COSTS, buyerTaxRate: 0.1, feeRate: 0.1 }), 1_773);
    assert.equal(sellingFee(10_000, { ...COSTS, promotedRate: 0.05 }), 1_471 + 540);
});

test("sale proceeds and purchase cost add up from their parts", () => {
    assert.deepEqual(saleProceeds(56_500, "graded", COSTS), { saleCents: 56_500, feeCents: 8_125, shipOutCents: 1_000, keepCents: 47_375 });
    assert.deepEqual(purchaseCost(30_000, 500, 0, COSTS), { itemCents: 30_000, shippingCents: 500, importCents: 0, taxCents: 2_516, totalCents: 33_016 });
    assert.equal(purchaseCost(30_000, 500, 700, COSTS).totalCents, 33_716);
    assert.ok(saleProceeds(200, "raw", COSTS).keepCents < 0);
});

test("the most to pay meets both targets and one cent more does not", () => {
    for (const targets of [TARGETS, { ...TARGETS, minProfitCents: 0, minReturn: 0 }, { ...TARGETS, minProfitCents: 0, minReturn: 0.35 }, { ...TARGETS, minProfitCents: 5_000 }]) {
        for (let keep = 2_500; keep < 90_000; keep += 1_237) {
            for (const [shipping, imports] of [[0, 0], [599, 0], [1_200, 850]]) {
                const limit = mostToPay(keep, shipping, imports, COSTS, targets);
                const clears = (item: number) => meetsTargets(keep, purchaseCost(item, shipping, imports, COSTS).totalCents, targets);
                if (limit === null) assert.equal(clears(1), false);
                else { assert.equal(clears(limit), true); assert.equal(clears(limit + 1), false); }
            }
        }
    }
    assert.equal(mostToPay(-300, 0, 0, COSTS, TARGETS), null);
});

test("breaking even is not a flip, even with no targets set", () => {
    const none = { ...TARGETS, minProfitCents: 0, minReturn: 0 };
    assert.equal(meetsTargets(10_000, 10_000, none), false);
    assert.equal(meetsTargets(10_001, 10_000, none), true);
    assert.equal(meetsTargets(12_000, 10_000, TARGETS), true);
    assert.equal(meetsTargets(11_999, 10_000, TARGETS), false);
});

test("a cheap copy of a card that sells daily is a buy, with every number shown", () => {
    const result = flip(input(), COSTS, TARGETS);
    // Sells $200: fee 200 x 1.08 x 13.25% + 0.40 = 29.02, post 5.00. Costs 105 x 1.0825 = 113.66.
    assert.equal(result.verdict, "buy");
    assert.equal(result.sale.keepCents, 16_598);
    assert.equal(result.purchase.totalCents, 11_366);
    assert.equal(result.profitCents, 5_232);
    assert.equal(result.returnRate, 5_232 / 11_366);
    assert.equal(result.daysToSell, 1);
    assert.equal(result.cheaperCopies, 0);
});

test("cheaper copies already for sale sell first, so they lengthen the wait but not the price", () => {
    const result = flip(input({ otherAsksCents: [17_500, 19_999, 20_000, 26_000] }), COSTS, TARGETS);
    assert.equal(result.sale.saleCents, 20_000);
    assert.equal(result.cheaperCopies, 2);
    assert.equal(result.daysToSell, 3);
    const crowded = flip(input({ resale: { sales: 2 }, otherAsksCents: Array(6).fill(15_000) }), COSTS, TARGETS);
    assert.equal(crowded.daysToSell, 105);
    assert.equal(crowded.verdict, "too-slow");
});

test("missing shipping uses the setting and says so", () => {
    const result = flip(input({ copy: { shippingCents: null } }), COSTS, TARGETS);
    assert.equal(result.shippingAssumed, true);
    assert.equal(result.purchase.shippingCents, 1_000);
    assert.equal(flip(input({ copy: { shippingCents: 0 } }), COSTS, TARGETS).shippingAssumed, false);
});

test("a price just over the limit becomes an offer only when the seller takes them", () => {
    const limit = flip(input(), COSTS, TARGETS).mostToPayCents!;
    const over = { itemCents: limit + 500 };
    assert.equal(flip(input({ copy: over }), COSTS, TARGETS).verdict, "price-too-high");
    const offered = flip(input({ copy: { ...over, acceptsOffers: true } }), COSTS, TARGETS);
    assert.equal(offered.verdict, "offer");
    assert.ok(offered.offer!.openCents <= limit);
    assert.ok(offered.profitAtOfferCents! >= TARGETS.minProfitCents);
    assert.equal(flip(input({ copy: { itemCents: limit * 2, acceptsOffers: true } }), COSTS, TARGETS).verdict, "price-too-high");
});

test("offers stay within 25% of asking, open near 15% unless the limit is lower, and never pass it", () => {
    assert.deepEqual(offerPlan(15_000, 70_000), { openCents: 13_500, limitCents: 15_000 });
    assert.deepEqual(offerPlan(50_000, 46_000), { openCents: 42_000, limitCents: 46_000 });
    assert.equal(offerPlan(50_000, 42_600)!.openCents, 42_000);
    assert.equal(offerPlan(50_000, 42_499)!.openCents, 42_000);
    assert.equal(offerPlan(50_000, 40_000)!.openCents, 40_000);
    assert.equal(offerPlan(50_000, 37_500)!.openCents, 37_500);
    assert.equal(offerPlan(50_000, 37_499), null);
    assert.equal(offerPlan(10_000, null), null);
    for (let asking = 100; asking < 300_000; asking += 379) for (const share of [0.75, 0.8, 0.85, 0.9, 1, 1.4]) {
        const limit = Math.floor(asking * share), plan = offerPlan(asking, limit);
        if (plan) assert.ok(plan.openCents <= limit && plan.openCents < asking && plan.openCents >= asking * 0.75);
    }
});

test("selling time follows the recorded pace, and no sales means no pace", () => {
    assert.equal(daysToSell({ sales: 10, windowDays: 30 }, 0), 3);
    assert.equal(daysToSell({ sales: 10, windowDays: 30 }, 4), 15);
    assert.equal(daysToSell({ sales: 0, windowDays: 30 }, 0), null);
    assert.equal(flip(input({ resale: { sales: 0 } }), COSTS, TARGETS).verdict, "too-slow");
    assert.equal(flip(input({ resale: { sales: 1, windowDays: 180 } }), COSTS, TARGETS).verdict, "too-slow");
});

test("ranking puts buys first, then offers, in the order asked for, without changing the input", () => {
    const make = (itemId: string, itemCents: number, sales = 30, acceptsOffers = false) => flip(input({ copy: { itemId, itemCents, acceptsOffers }, resale: { sales } }), COSTS, TARGETS);
    const flips = [make("high", 19_000), make("offer", 12_800, 30, true), make("good", 11_000, 60), make("best", 9_000, 10), make("slow", 8_000, 0)];
    const ids = (order?: "profit" | "return" | "fastest") => rankFlips(flips, order).map(f => f.copy.itemId);
    assert.deepEqual(ids(), ["best", "good", "offer", "slow", "high"]);
    assert.deepEqual(ids("fastest"), ["good", "best", "offer", "slow", "high"]);
    assert.equal(flips[0].copy.itemId, "high");
});

test("bad settings and amounts are refused instead of priced", () => {
    assert.throws(() => sellingFee(10.5, COSTS), RangeError);
    assert.throws(() => purchaseCost(-1, 0, 0, COSTS), RangeError);
    assert.throws(() => sellingFee(100, { ...COSTS, feeRate: 13.25 }), RangeError);
    assert.throws(() => flip(input({ resale: { cents: NaN } }), COSTS, TARGETS), RangeError);
    assert.throws(() => flip(input(), COSTS, { ...TARGETS, sellWithinDays: 0 }), RangeError);
    assert.doesNotThrow(() => flip(input(), FLIP_COSTS, FLIP_TARGETS));
});

test("targets are met at the cautious price, while profit is shown at the estimate", () => {
    const room: ResaleRoom = { firmSales: { raw: 10, graded: 5 }, firm: { raw: 0.12, graded: 0.08 }, thin: { raw: 0.17, graded: 0.17 } };
    const plain = flip(input(), COSTS, TARGETS), firm = flip(input(), COSTS, TARGETS, room), thin = flip(input({ resale: { sales: 9 } }), COSTS, TARGETS, room);
    assert.equal(firm.profitCents, plain.profitCents);
    assert.equal(firm.cautiousSale.saleCents, 17_600);
    assert.equal(thin.cautiousSale.saleCents, 16_600);
    assert.ok(thin.mostToPayCents! < firm.mostToPayCents! && firm.mostToPayCents! < plain.mostToPayCents!);
    assert.equal(roomFor("graded", 5, room), 0.08);
    // Priced at the limit, a sale at the cautious price still meets both targets.
    assert.ok(meetsTargets(thin.cautiousSale.keepCents, purchaseCost(thin.mostToPayCents!, 500, 0, COSTS).totalCents, TARGETS));
    assert.throws(() => roomFor("raw", 1, { ...room, thin: { raw: 1, graded: 0 } }), RangeError);
});
