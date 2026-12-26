import sql from "mssql";

/** The SQL Server copy of the live database on this computer (scripts/local-database.ts). */
export function localPool(env = process.env, database = "pokescout") {
    const password = env.POKESCOUT_LOCAL_SQL_PASSWORD;
    if (!password) throw Error("Set POKESCOUT_LOCAL_SQL_PASSWORD to use the database on this computer.");
    return new sql.ConnectionPool({ server: "127.0.0.1", port: Number(env.POKESCOUT_LOCAL_SQL_PORT) || 14330, database, user: "pokescout_local", password,
        options: { encrypt: true, trustServerCertificate: true }, requestTimeout: 600_000, pool: { min: 1, max: 1 } });
}
