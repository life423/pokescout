// Pokescout's own Azure SQL database (the free serverless offer), for NEW data only.
// The JSON-file storage keeps everything it holds today; nothing is migrated here.
// Both settings are names, not secrets: sign-in uses the app's managed identity when
// hosted and the developer's `az login` locally, so no password exists anywhere.

export interface DbSettings {
    server: string;
    database: string;
}

/** The database to use, or undefined when POKESCOUT_SQL_SERVER is unset (the app then runs as before). */
export function dbSettings(env: NodeJS.ProcessEnv = process.env): DbSettings | undefined {
    const rawServer = env.POKESCOUT_SQL_SERVER?.trim() ?? "";
    if (!rawServer) return undefined;
    // Test runs never reach the real database, even when .env names it.
    if (env.NODE_TEST_CONTEXT && env.POKESCOUT_SQL_TEST !== "1") return undefined;
    const server = rawServer.includes(".") ? rawServer : `${rawServer}.database.windows.net`;
    const database = env.POKESCOUT_SQL_DATABASE?.trim() || "pokescout";
    if (!/^[a-z0-9][a-z0-9-]{0,62}\.database\.windows\.net$/i.test(server)) {
        throw new Error("POKESCOUT_SQL_SERVER must be an Azure SQL server name, such as sql-pokescout-centralus.database.windows.net.");
    }
    if (!/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(database)) throw new Error("POKESCOUT_SQL_DATABASE is not a valid database name.");
    return { server, database };
}
