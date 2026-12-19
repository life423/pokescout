import { dbSettings } from "./config.ts";
import { applySchema, type MigrationResult } from "./migrate.ts";
import { closePool, getPool } from "./pool.ts";
import { withDbRetry } from "./retry.ts";
import type { SalesRepository } from "./sales-repository.ts";
import { createSqlSalesRepository } from "./sql-sales-repository.ts";

export type { SalesRepository, SoldSale, StoredSale, SaleCheck, StoredSaleCheck } from "./sales-repository.ts";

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

/**
 * Runs database work without making anyone wait for it (writes retry while a paused
 * database wakes). Failures are logged and dropped: the database only adds to what
 * the app already does.
 */
export function inBackground(label: string, work: (sales: SalesRepository) => Promise<unknown>): void {
    const sales = getSalesRepository();
    if (!sales) return;
    void work(sales).catch(error => console.error(`Database write skipped (${label}): ${describe(error)}`));
}

export async function stopDatabase(): Promise<void> {
    ready = undefined;
    repository = undefined;
    await closePool();
}
