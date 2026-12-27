import { getSalesRepository, type SalesRepository, type SoldSale as SaleRow } from "../db/index.ts";
import { validateSale, type SaleCheckKind } from "../db/sales-repository.ts";
import type { SoldSale } from "../../shared/market-value.ts";

// Check value's sales and title reads in Pokescout's own database (server/db), when one is set up
// (POKESCOUT_SQL_SERVER). The JSON stores stay the working copy and the fallback: every sale read from
// PKMNPrices is also kept in sold_sales, and every title read in sale_checks, so the data outlives the
// caches and a read made on one machine is found on another. Writes never make a lookup wait, and nothing is lost when the
// database is down: the JSON stores mark what it hasn't taken yet and send it again on later lookups.

type Repository = () => SalesRepository | undefined;
/** The database, or none when it isn't set up or its settings are wrong (the app runs on its JSON stores either way). */
const database: Repository = () => { try { return getSalesRepository(); } catch { return undefined; } };
const describe = (error: unknown) => error instanceof Error ? error.message.slice(0, 200) : String(error);

/** Sales and reads are keyed by PKMNPrices' own row id: it names one eBay sale and never changes. */
export const SALE_SOURCE = "pkmnprices";

/** One sale as a sold_sales row. The printing is the PKMNPrices card and, when PKMNPrices labeled it, its variant. */
export function saleRow(cardId: number, sale: SoldSale): SaleRow {
    const grade = sale.grade === null ? null : Number(sale.grade);
    return {
        printingId: sale.variant ? `pkmnprices-${cardId}:${sale.variant}`.slice(0, 128) : `pkmnprices-${cardId}`,
        source: SALE_SOURCE, sourceSaleId: String(sale.id), title: sale.title,
        priceCents: Math.round(sale.price * 100), shippingCents: null, currency: sale.currency.toUpperCase(),
        soldAt: new Date(`${sale.soldOn}T00:00:00Z`), isSlab: sale.grader !== null,
        grader: sale.grader, grade: grade !== null && Number.isFinite(grade) && grade >= 0 && grade <= 10 ? grade : null,
        // A raw sale's condition is decided per lookup (title words, then a title read kept in sale_checks).
        conditionLabel: null, conditionSource: null, excludedReason: null, raw: sale,
    };
}

/** Keeps sales in sold_sales. True once every one is written (or can never be: the database would refuse it); false when
 * there is no database or it couldn't be reached, so the caller keeps them pending and sends them again later. */
export async function keepSales(cardId: number, sales: readonly SoldSale[], repository: Repository = database): Promise<boolean> {
    if (!sales.length) return true;
    const db = repository();
    if (!db) return false;
    // A sale the database would refuse (an odd currency code, say) is skipped, not the whole batch.
    const rows = sales.flatMap(sale => { try { return [validateSale(saleRow(cardId, sale))]; } catch { return []; } });
    try { for (let index = 0; index < rows.length; index += 200) await db.upsertSales(rows.slice(index, index + 200)); return true; }
    catch (error) { console.error("Database write put off (sold sales):", describe(error)); return false; }
}

/** Keeps one title read in sale_checks. True once written; false to try again later. */
export async function keepTitleRead(saleId: number, model: string, result: unknown, repository: Repository = database): Promise<boolean> {
    const db = repository();
    if (!db) return false;
    try { await db.putSaleCheck({ source: SALE_SOURCE, sourceSaleId: String(saleId), kind: "condition", model, result }); return true; }
    catch (error) { console.error("Database write put off (title read):", describe(error)); return false; }
}

export const SAVED_READS_WAIT_MS = 3000;
function withDeadline<T>(work: Promise<T>, deadline: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("The database didn't answer in time.")), Math.max(0, deadline - Date.now())); });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Title reads the database holds for these sales (an empty map without a database, or when it can't be reached). */
export const savedTitleReads = (saleIds: readonly number[], repository: Repository = database) => savedChecks(saleIds, "condition", repository);

// The "printing" checks: what eBay's own record of the listing says (sale-records.ts).
export const RECORD_SOURCE = "ebay-record-v1";
export const savedSaleRecords = (saleIds: readonly number[], repository: Repository = database) => savedChecks(saleIds, "printing", repository);

async function savedChecks(saleIds: readonly number[], kind: SaleCheckKind, repository: Repository): Promise<Map<number, unknown>> {
    const db = repository(), found = new Map<number, unknown>();
    if (!db || !saleIds.length) return found;
    // A lookup doesn't wait long for a slow database: it reads the titles itself.
    try {
        const checks = await withDeadline(db.getSaleChecks(SALE_SOURCE, [...new Set(saleIds)].map(String), kind), Date.now() + SAVED_READS_WAIT_MS);
        for (const check of checks) found.set(Number(check.sourceSaleId), check.result);
    } catch (error) { console.error(`Database ${kind} checks skipped:`, describe(error)); }
    return found;
}
