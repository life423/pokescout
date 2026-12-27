import type { Edition } from "./printing.ts";
import { savedSaleRecords } from "./sales-db.ts";

// What eBay's own record of a sold listing says about it, for what its title leaves out. The seller ticked these, so they rank below
// the title. They are looked up apart from any price, which is what lets them settle an edition: a sale is never left out because
// its price looks like another edition's.

export interface SaleRecord {
    /** Null when the record names none, or its parts disagree. */
    edition: Edition | null;
    /** True when the record calls the card graded, whatever its title says. */
    graded: boolean;
}

export function parseRecord(value: unknown): SaleRecord | null {
    if (!value || typeof value !== "object") return null;
    const { edition, graded } = value as Record<string, unknown>;
    if (edition !== null && edition !== "first-edition" && edition !== "shadowless" && edition !== "unlimited" || typeof graded !== "boolean") return null;
    return { edition, graded };
}

/** The records we hold for these sales. None without a database, or when it doesn't answer in time. */
export async function readRecords(saleIds: readonly number[], recall = savedSaleRecords): Promise<Map<number, SaleRecord>> {
    return new Map([...await recall(saleIds)].flatMap(([id, value]) => { const record = parseRecord(value); return record ? [[id, record] as const] : []; }));
}
