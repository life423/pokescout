import type { Edition } from "./printing.ts";
import { savedSaleRecords } from "./sales-db.ts";

// What a sold listing's own page says about it, for what its title leaves out: its picture first, then what the seller filled in. A form
// that says 1st Edition by itself settles nothing (a third of those checked by picture had no stamp). They rank below the title. They are looked up apart from any price, which is what lets them settle an edition: a sale is never left out because
// its price looks like another edition's.

export interface SaleRecord {
    /** Null when nothing settles it. */
    edition: Edition | null;
    /** True when the record calls the card graded, whatever its title says. */
    graded: boolean;
    /** What its picture shows, when someone looked: this card, its anniversary reprint, or something else (another product, several cards). */
    shows?: "this card" | "reprint" | "other";
}

export function parseRecord(value: unknown): SaleRecord | null {
    if (!value || typeof value !== "object") return null;
    const { edition, graded, shows } = value as Record<string, unknown>;
    if (edition !== null && edition !== "first-edition" && edition !== "shadowless" && edition !== "unlimited" || typeof graded !== "boolean" || shows !== undefined && shows !== "this card" && shows !== "reprint" && shows !== "other") return null;
    return { edition, graded, ...shows ? { shows } : {} };
}

/** The records we hold for these sales. None without a database, or when it doesn't answer in time. */
export async function readRecords(saleIds: readonly number[], recall = savedSaleRecords): Promise<Map<number, SaleRecord>> {
    return new Map([...await recall(saleIds)].flatMap(([id, value]) => { const record = parseRecord(value); return record ? [[id, record] as const] : []; }));
}
