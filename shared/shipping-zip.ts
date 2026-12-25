export const validShippingZip = (value: unknown): value is string => typeof value === "string" && /^\d{5}(?:-\d{4})?$/.test(value);

/** Where delivery prices are worked out until someone enters their own ZIP: near the middle of the
 * country, so a price that depends on distance isn't far off for anyone. */
export const DEFAULT_SHIPPING_ZIP = "64106";
export const DEFAULT_SHIPPING_PLACE = "Kansas City, MO";
/** A ZIP nobody has chosen yet carries `isDefault`, so the page can ask for a real one. */
export interface ShippingZip { zip: string | null; isDefault?: true }
