import { taxedCents } from "../money.ts";
import { assertCents, percent, type Cents } from "./money.ts";
import type { DeliveredPrice, TaxContext } from "./contracts.ts";

// Sales tax, so a shelf price and an eBay price are compared as what actually
// leaves the buyer's wallet. Rounding reuses shared/money.ts (exact decimal,
// half-cent up), the same rule the sniper's acquisition cost uses.

/** Sanity bound: no US combined sales tax rate is anywhere near this. */
export const MAX_TAX_RATE = 0.2;

export function assertTaxContext(tax: TaxContext): void {
    for (const [name, rate] of [["shop tax rate", tax.shopRate], ["eBay tax rate", tax.ebayRate]] as const) {
        if (!Number.isFinite(rate) || rate < 0 || rate > MAX_TAX_RATE) throw new RangeError(`${name} must be a decimal from 0 to ${MAX_TAX_RATE}, got ${rate}`);
    }
}

function taxed(cents: Cents, rate: number): Cents {
    const total = taxedCents(cents, rate);
    if (!Number.isSafeInteger(total)) throw new RangeError("taxed total is not a usable amount");
    return total;
}

/** What the shop's shelf price costs at the register. */
export function shopOutTheDoor(shelfCents: Cents, tax: TaxContext): Cents {
    assertCents("shelf price", shelfCents);
    assertTaxContext(tax);
    return taxed(shelfCents, tax.shopRate);
}

/**
 * What an eBay copy costs after eBay collects tax. Tax is on the item, and on
 * shipping where the state taxes it; import charges are never taxed again.
 */
export function ebayOutTheDoor(delivered: DeliveredPrice, tax: TaxContext): Cents {
    for (const [name, value] of Object.entries(delivered)) assertCents(`eBay ${name}`, value);
    if (delivered.itemCents + delivered.shippingCents + delivered.importCents !== delivered.totalCents) throw new RangeError("eBay price parts don't add up to its total");
    assertTaxContext(tax);
    const taxable = delivered.itemCents + (tax.ebayTaxesShipping ? delivered.shippingCents : 0);
    const untaxed = (tax.ebayTaxesShipping ? 0 : delivered.shippingCents) + delivered.importCents;
    return taxed(taxable, tax.ebayRate) + untaxed;
}

/**
 * A recent-sold price after eBay tax. Sold prices carry no shipping split, so
 * the whole amount is taxed as the item and shipping is left out, which can
 * only understate what buying on eBay costs and so keeps the walk-away low.
 */
export function soldOutTheDoor(soldCents: Cents, tax: TaxContext): Cents {
    assertCents("recent sold", soldCents);
    assertTaxContext(tax);
    return taxed(soldCents, tax.ebayRate);
}

/** The highest shelf price whose register total is at most `totalCents`. */
export function maxShelfPrice(totalCents: Cents, tax: TaxContext): Cents {
    assertCents("total", totalCents);
    assertTaxContext(tax);
    let shelf = Math.floor(totalCents / (1 + tax.shopRate));
    // The float guess is within a cent or two; settle it against the exact rounding.
    while (taxed(shelf + 1, tax.shopRate) <= totalCents) shelf += 1;
    while (shelf > 0 && taxed(shelf, tax.shopRate) > totalCents) shelf -= 1;
    return shelf;
}

/**
 * One plain line about tax for the offer card, or null when tax changes
 * nothing between the two sides. `shippingCents` is the eBay side's shipping
 * (0 for the Pokescout price), so "on the item only" is said only when it matters.
 */
export function taxNote(tax: TaxContext, shippingCents: Cents): string | null {
    assertCents("shipping", shippingCents);
    const shippingMatters = !tax.ebayTaxesShipping && shippingCents > 0 && tax.ebayRate > 0;
    if (tax.shopRate === tax.ebayRate && !shippingMatters) {
        return tax.shopRate === 0 ? null : `Prices are before the ${percent(tax.shopRate)} sales tax, which the shop and eBay both charge.`;
    }
    const shop = tax.shopRate === 0 ? "The shop charges no sales tax" : `The shop charges ${percent(tax.shopRate)} sales tax`;
    const ebay = tax.ebayRate === 0 ? "eBay charges none" : `eBay charges ${percent(tax.ebayRate)}${shippingMatters ? " on the item only" : ""}`;
    return `${shop} and ${ebay}, so the most to pay is the shelf price that costs the same after tax.`;
}
