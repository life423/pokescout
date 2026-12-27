import assert from "node:assert/strict";
import { test } from "node:test";
import { deliveredPrice, deliveredValue, itemPrice, marketValue, netProceeds, shippingFrom } from "../../shared/price-basis.ts";
import { curveAt, usualShipping, withUsualShipping } from "../../shared/usual-shipping.ts";
import { drawCurve, fitShipping, shippingPoints, type ShippingSeen } from "../../server/value/usual-shipping-fit.ts";

test("shipping nobody quoted stays unknown and is never free", () => {
    for (const missing of [null, undefined, NaN, -1, -0.001, 0.001, Infinity, 1e300]) assert.deepEqual(shippingFrom(missing), { known: false });
    assert.deepEqual(shippingFrom(0), { known: true, cents: 0 });
    assert.equal(deliveredPrice(itemPrice(2_000), shippingFrom(null)), null);
});

test("a free copy can cost less delivered than one with a lower item price", () => {
    const paid = deliveredPrice(itemPrice(2_000), shippingFrom(5))!, free = deliveredPrice(itemPrice(2_400), shippingFrom(0))!;
    assert.deepEqual([paid.cents, free.cents], [2_500, 2_400]);
});

test("proceeds take fees and postage off, and count shipping the buyer pays", () => {
    const value = marketValue(10_000), free = netProceeds(value, "raw"), paid = netProceeds(deliveredValue(value, 500), "raw");
    assert.equal(free.cents, 10_000 - free.feeCents - free.postageCents);
    assert.ok(paid.cents > free.cents && paid.cents < free.cents + 500, "eBay takes its fee on the shipping too");
    assert.ok(netProceeds(marketValue(100), "raw").cents < 0);
});

test("the usual shipping runs straight between its points and flat past its ends", () => {
    const curve = [{ price: 10, shipping: 2 }, { price: 1000, shipping: 6 }];
    assert.deepEqual([1, 10, 100, 1000, 9999].map(price => Math.round(curveAt(curve, price) * 100) / 100), [2, 2, 4, 6, 6]);
    const value = withUsualShipping(marketValue(10_000), curve);
    assert.deepEqual([value.basis, value.cents, value.usualShippingCents, value.value.cents], ["delivered-value", 10_400, 400, 10_000]);
    assert.ok(usualShipping(50) >= 0);
});

const seen = (card: string, price: number, shipping: number | null, itemId = `${card}-${price}-${shipping}`): ShippingSeen => ({ card, itemId, price, shipping });

test("an unknown amount teaches nothing, and a listing seen twice counts once", () => {
    const points = shippingPoints([seen("a", 10, null), seen("a", 10, 4, "x"), seen("a", 10, 5, "x"), seen("a", 12, 1, "y"), seen("b", 10, 3)]);
    assert.deepEqual(points.map(point => [point.card, point.y, point.weight]), [["a", 5, 0.5], ["a", 1, 0.5], ["b", 3, 1]]);
});

test("the line bends only when cards left out say it should", () => {
    const flat = Array.from({ length: 40 }, (_, index) => seen(`c${index}`, 5 * 1.2 ** index, index % 2 ? 0 : 6));
    assert.equal(fitShipping(flat).chosen, 1);
    assert.ok(Math.abs(fitShipping(flat).curve[0]!.shipping - 3) < 1e-9);
    const rising = Array.from({ length: 40 }, (_, index) => seen(`c${index}`, 5 * 1.2 ** index, index / 4));
    const { chosen, curve } = fitShipping([...rising, seen("late", 20, null)]);
    assert.ok(chosen > 1 && curve.at(-1)!.shipping > curve[0]!.shipping);
    assert.equal(fitShipping([...rising, seen("late", 20, null)]).unknown, 1);
});

test("a dearer copy is never worth less delivered, whatever the listings say", () => {
    // Shipping that falls from $20 to nothing between $2 and $4 would undo the higher price.
    const curve = drawCurve(shippingPoints(Array.from({ length: 40 }, (_, index) => seen(`c${index}`, 1 + index / 10, index < 15 ? 20 : 0))), 4);
    for (const line of [curve, undefined]) {
        let last = 0;
        for (let worth = 0.01; worth < 50_000; worth *= 1.01) {
            const total = worth + usualShipping(worth, line);
            assert.ok(Number.isFinite(total) && total >= last - 1e-9, `${worth}: ${total} after ${last}`);
            last = total;
        }
    }
});
