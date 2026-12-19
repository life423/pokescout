import { getSalesRepository, type SalesRepository, type SoldSale as SaleRow } from "../db/index.ts";
import { validateSale } from "../db/sales-repository.ts";
import type { SoldSale } from "../../shared/market-value.ts";

// Check value's sales and title reads in Pokescout's own database (server/db), when one is set up
// (POKESCOUT_SQL_SERVER). The JSON stores stay the working copy and the fallback: every sale read from
// PKMNPrices is also kept in sold_sales, and every title read in sale_checks, so the data outlives the
// caches and a read made on one machine is found on another. Writes never make a lookup wait.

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

/** Keeps newly read sales in sold_sales, in the background. The promise is for tests; callers don't wait on it. */
export function keepSales(cardId: number, sales: readonly SoldSale[], repository: Repository = database): Promise<void> {
    if (!sales.length) return Promise.resolve();
    const db = repository();
    if (!db) return Promise.resolve();
    // A sale the database would refuse (an odd currency code, say) is skipped, not the whole batch.
    const rows = sales.flatMap(sale => { try { return [validateSale(saleRow(cardId, sale))]; } catch { return []; } });
    return (async () => { for (let index = 0; index < rows.length; index += 200) await db.upsertSales(rows.slice(index, index + 200)); })()
        .catch(error => console.error("Database write skipped (sold sales):", describe(error)));
}

/** Keeps one title read in sale_checks, in the background. */
export function keepTitleRead(saleId: number, model: string, result: unknown, repository: Repository = database): Promise<void> {
    const db = repository();
    if (!db) return Promise.resolve();
    return db.putSaleCheck({ source: SALE_SOURCE, sourceSaleId: String(saleId), kind: "condition", model, result })
        .catch(error => console.error("Database write skipped (title read):", describe(error)));
}

export const SAVED_READS_WAIT_MS = 3000;
function withDeadline<T>(work: Promise<T>, deadline: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<never>((_, reject) => { timer = setTimeout(() => reject(new Error("The database didn't answer in time.")), Math.max(0, deadline - Date.now())); });
    return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

/** Title reads the database holds for these sales (an empty map without a database, or when it can't be reached). */
export async function savedTitleReads(saleIds: readonly number[], repository: Repository = database): Promise<Map<number, unknown>> {
    const db = repository(), found = new Map<number, unknown>();
    if (!db || !saleIds.length) return found;
    // A paused database wakes in about a minute: a lookup doesn't wait for it, it reads the titles itself.
    const deadline = Date.now() + SAVED_READS_WAIT_MS;
    try {
        for (let index = 0; index < saleIds.length && Date.now() < deadline; index += 16) {
            const batch = saleIds.slice(index, index + 16);
            const checks = await withDeadline(Promise.all(batch.map(id => db.getSaleCheck(SALE_SOURCE, String(id), "condition"))), deadline);
            checks.forEach((check, at) => { if (check) found.set(batch[at]!, check.result); });
        }
    } catch (error) { console.error("Database title reads skipped:", describe(error)); }
    return found;
}
