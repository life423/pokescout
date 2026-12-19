import sql from "mssql";
import { DefaultAzureCredential } from "@azure/identity";
import type { DbSettings } from "./config.ts";

// One connection pool for the whole app, opened on first use. Sign-in is an Entra
// token: the Container App's managed identity when hosted, `az login` on a dev machine.

let current: { key: string; pool: Promise<sql.ConnectionPool> } | undefined;

export function getPool(settings: DbSettings): Promise<sql.ConnectionPool> {
    const key = `${settings.server}/${settings.database}`;
    if (current?.key === key) return current.pool;
    const pool = (async () => {
        const connection = new sql.ConnectionPool({
            server: settings.server,
            database: settings.database,
            authentication: { type: "token-credential", options: { credential: new DefaultAzureCredential() } },
            options: { encrypt: true, trustServerCertificate: false, enableArithAbort: true, appName: "Pokescout" },
            pool: { max: 4, min: 0, idleTimeoutMillis: 60_000 },
            // A paused database can take about a minute to accept the first login.
            connectionTimeout: 75_000,
            requestTimeout: 60_000,
        });
        connection.on("error", () => { /* failed requests report their own errors */ });
        try { return await connection.connect(); }
        catch (error) { await connection.close().catch(() => {}); throw error; }
    })();
    const entry = { key, pool };
    current = entry;
    // A failed connect is forgotten so the next attempt starts over.
    pool.catch(() => { if (current === entry) current = undefined; });
    return pool;
}

export async function closePool(): Promise<void> {
    const entry = current;
    current = undefined;
    if (!entry) return;
    try { await (await entry.pool).close(); } catch { /* it never opened */ }
}
