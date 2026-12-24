import { test } from "node:test";
import assert from "node:assert/strict";
import { ebayOutTheDoor, maxShelfPrice, shopOutTheDoor, soldOutTheDoor, taxNote } from "../../shared/shop/tax.ts";
import { offerPricesFrom, suggestOffer } from "../../shared/shop/offer.ts";
import { scenarios } from "./fixtures.ts";
import type { TaxContext } from "../../shared/shop/contracts.ts";

const DALLAS: TaxContext = { shopRate: 0.0825, ebayRate: 0.0825, ebayTaxesShipping: true };
const buyNow = { itemCents: 17250, shippingCents: 750, importCents: 0, totalCents: 18000 };

test("register and eBay totals round the half cent up from the exact decimal", () => {
    assert.equal(shopOutTheDoor(6200, DALLAS), 6712, "$62 at 8.25% is $67.12, not $67.11");
    assert.equal(ebayOutTheDoor(buyNow, DALLAS), 19485);
    assert.equal(soldOutTheDoor(20000, DALLAS), 21650);
    assert.equal(ebayOutTheDoor(buyNow, { ...DALLAS, ebayTaxesShipping: false }), 18673 + 750);
    assert.equal(ebayOutTheDoor({ itemCents: 16000, shippingCents: 1200, importCents: 900, totalCents: 18100 }, DALLAS), 18619 + 900, "import charges aren't taxed again");
});

test("the highest shelf price whose register total stays within a budget", () => {
    assert.equal(maxShelfPrice(10825, DALLAS), 10000);
    assert.equal(maxShelfPrice(10824, DALLAS), 9999);
    assert.equal(maxShelfPrice(0, DALLAS), 0);
    assert.equal(maxShelfPrice(19423, DALLAS), 17943);
    for (let total = 0; total < 3000; total += 37) {
        const shelf = maxShelfPrice(total, DALLAS);
        assert.ok(shopOutTheDoor(shelf, DALLAS) <= total && shopOutTheDoor(shelf + 1, DALLAS) > total, `${total}`);
    }
});

test("same tax on both sides leaves the most to pay exactly where it was", () => {
    const result = suggestOffer({ ...offerPricesFrom(scenarios.store()), tax: DALLAS, shopPriceCents: 21000 });
    assert.ok(result.ok);
    assert.equal(result.offer.walkAwayCents, 18000);
    assert.equal(result.offer.openingCents, 14500);
    assert.ok(result.offer.reasons.includes("Prices are before the 8.25% sales tax, which the shop and eBay both charge."));
});

test("a shop that charges no tax can be paid more on the shelf, and every number in the reasons is a shelf price", () => {
    const tax = { ...DALLAS, shopRate: 0 };
    const result = suggestOffer({ ...offerPricesFrom(scenarios.store()), tax, shopPriceCents: 19000 });
    assert.ok(result.ok);
    assert.equal(result.offer.walkAwayCents, 19485);
    assert.equal(result.offer.walkAwayEbayCents, 18000);
    assert.equal(result.offer.verdict, "fair", "$190 cash is under $194.85 on eBay after tax");
    assert.equal(result.offer.reasons[0], "Most to pay $194.85 on the shelf. After tax, the Pokescout price works out to $216.50 and the cheapest checked NM copy to $194.85.");
    assert.ok(result.offer.reasons.includes("The shop charges no sales tax and eBay charges 8.25%, so the most to pay is the shelf price that costs the same after tax."));
});

test("untaxed eBay shipping lowers the shelf most to pay a little, and is mentioned only when shipping costs something", () => {
    const tax = { ...DALLAS, ebayTaxesShipping: false };
    const result = suggestOffer({ ...offerPricesFrom(scenarios.store()), tax });
    assert.ok(result.ok);
    assert.equal(result.offer.walkAwayCents, 17943);
    assert.match(result.offer.taxNote!, /eBay charges 8.25% on the item only/);
    assert.equal(taxNote(tax, 0), "Prices are before the 8.25% sales tax, which the shop and eBay both charge.");
});

test("tax is applied to both prices before picking the lower one", () => {
    const prices = { ...offerPricesFrom(scenarios.store()), reference: { cents: 18200, estimated: false, salesUsed: 14 } };
    const plain = suggestOffer(prices);
    const taxed = suggestOffer({ ...prices, tax: { shopRate: 0.0825, ebayRate: 0.0825, ebayTaxesShipping: false } });
    assert.ok(plain.ok && taxed.ok);
    assert.equal(plain.offer.walkAwayFrom, "buy-now");
    assert.equal(taxed.offer.walkAwayFrom, "buy-now");
    assert.ok(taxed.offer.walkAwayCents < plain.offer.walkAwayCents);
});

test("an eBay price with broken parts is refused before tax", () => {
    assert.throws(() => ebayOutTheDoor({ itemCents: -100, shippingCents: 0, importCents: 0, totalCents: -100 }, DALLAS), RangeError);
    assert.throws(() => ebayOutTheDoor({ itemCents: 100, shippingCents: 50, importCents: 0, totalCents: 100 }, DALLAS), RangeError);
});

test("impossible tax rates are refused and no tax at all adds no note", () => {
    assert.throws(() => shopOutTheDoor(100, { ...DALLAS, shopRate: -0.01 }), RangeError);
    assert.throws(() => shopOutTheDoor(100, { ...DALLAS, ebayRate: 0.5 }), RangeError);
    assert.throws(() => shopOutTheDoor(100, { ...DALLAS, shopRate: NaN }), RangeError);
    assert.equal(taxNote({ shopRate: 0, ebayRate: 0, ebayTaxesShipping: true }, 100), null);
});
