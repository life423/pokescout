import { dbSettings } from "./config.ts";
import { applySchema, type MigrationResult } from "./migrate.ts";
import { closePool, getPool } from "./pool.ts";
import { withDbRetry } from "./retry.ts";
import type { SalesRepository } from "./sales-repository.ts";
import { createSqlSalesRepository } from "./sql-sales-repository.ts";

export type { SalesRepository, SoldSale, StoredSale, SaleCheck, StoredSaleCheck } from "./sales-repository.ts";

// One short transaction per turn, outside startup and request latency. Retry
// interruptions without waking an idle database once the backlog is empty. Wait
// longer after each failure, so a small plan is not kept busy by a turn it can't finish.
let expiryTimer: NodeJS.Timeout | undefined;
function scheduleExpiry(pool: Awaited<ReturnType<typeof getPool>>, delay = 1000, retry = 60_000) {
    expiryTimer = setTimeout(async () => {
        try {
            const result = await pool.request().execute<{ changed: number }>("dbo.expire_listing_copies");
            if (expiryTimer && result.recordset[0]?.changed) scheduleExpiry(pool);
        } catch {
            if (expiryTimer) {
                console.warn(`Listing cleanup incomplete. Retrying in ${retry / 60_000} min.`);
                scheduleExpiry(pool, retry, Math.min(retry * 2, 3_600_000));
            }
        }
    }, delay).unref();
}

let ready: Promise<MigrationResult | undefined> | undefined;

/**
 * Connects and applies the schema in the background. Never throws and never delays
 * startup: with POKESCOUT_SQL_SERVER unset it does nothing and the app runs as before.
 */
export function startDatabase(signal?: AbortSignal): Promise<MigrationResult | undefined> {
    if (ready) return ready;
    ready = (async () => {
        let settings;
        try { settings = dbSettings(); }
        catch (error) { console.error(`Database disabled: ${(error as Error).message}`); return undefined; }
        if (!settings) return undefined;
        try {
            const result = await withDbRetry(async () => applySchema(await getPool(settings)), {
                signal,
                onRetry: (_error, attempt, delay) => console.log(`Database ${settings.database} not reachable yet (it may be waking up); retry ${attempt} in ${Math.round(delay / 1000)}s.`),
            });
            console.log(`Database connected: ${settings.database} on ${settings.server}, schema version ${result.version}${result.applied.length ? ` (applied ${result.applied.join(", ")})` : " (up to date)"}.`);
            if (!signal?.aborted) scheduleExpiry(await getPool(settings));
            return result;
        } catch (error) {
            console.error(`Database ${settings.database} could not be prepared; the app keeps running without it. ${describe(error)}`);
            ready = undefined; // a later call may try again
            return undefined;
        }
    })();
    return ready;
}

function describe(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    // Never echo tokens or connection details beyond the message itself.
    return message.replace(/eyJ[\w-]+\.[\w-]+\.[\w-]+/g, "[token]").slice(0, 300);
}

let repository: SalesRepository | undefined;

/** The sales repository, or undefined when no database is configured. */
export function getSalesRepository(): SalesRepository | undefined {
    const settings = dbSettings();
    if (!settings) return undefined;
    repository ??= createSqlSalesRepository(() => getPool(settings));
    return repository;
}

export async function stopDatabase(): Promise<void> {
    clearTimeout(expiryTimer);
    expiryTimer = undefined;
    ready = undefined;
    repository = undefined;
    await closePool();
}
