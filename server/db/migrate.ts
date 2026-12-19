import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import sql from "mssql";

// Numbered schema files (001_name.sql, 002_name.sql, ...) are applied once each, in
// order, and recorded in schema_version. Files are never edited after they ship: a
// change is a new numbered file. An app lock keeps two starting replicas from racing.

export const SCHEMA_DIRECTORY = path.join(path.dirname(fileURLToPath(import.meta.url)), "schema");

export interface SchemaFile {
    version: number;
    name: string;
    batches: string[];
}

/** Splits a script on lines that hold only GO, the way sqlcmd does. */
export function splitBatches(script: string): string[] {
    return script.replace(/^﻿/, "").split(/^\s*GO\s*;?\s*$/gim).map(batch => batch.trim()).filter(Boolean);
}

export async function loadSchemaFiles(directory = SCHEMA_DIRECTORY): Promise<SchemaFile[]> {
    const files: SchemaFile[] = [];
    for (const entry of (await fs.readdir(directory)).sort()) {
        if (!entry.endsWith(".sql")) continue;
        const match = /^(\d{3,})_([a-z0-9_]+)\.sql$/.exec(entry);
        if (!match) throw new Error(`Schema file ${entry} must be named like 001_name.sql.`);
        const version = Number(match[1]);
        if (files.some(file => file.version === version)) throw new Error(`Two schema files share version ${version}.`);
        files.push({ version, name: match[2]!, batches: splitBatches(await fs.readFile(path.join(directory, entry), "utf8")) });
    }
    files.sort((a, b) => a.version - b.version);
    files.forEach((file, index) => {
        if (file.version !== index + 1) throw new Error(`Schema files must be numbered 1, 2, 3 ... without gaps; found ${file.version} at position ${index + 1}.`);
        if (!file.batches.length) throw new Error(`Schema file ${file.version} is empty.`);
    });
    return files;
}

export interface MigrationResult {
    version: number;
    applied: string[];
}

export async function applySchema(pool: sql.ConnectionPool, files?: SchemaFile[]): Promise<MigrationResult> {
    const schema = files ?? await loadSchemaFiles();
    const transaction = new sql.Transaction(pool);
    await transaction.begin(sql.ISOLATION_LEVEL.SERIALIZABLE);
    try {
        const request = () => new sql.Request(transaction);
        const lock = await request().query<{ result: number }>(
            "DECLARE @result INT; EXEC @result = sp_getapplock @Resource = 'pokescout_schema', @LockMode = 'Exclusive', @LockOwner = 'Transaction', @LockTimeout = 60000; SELECT @result AS result;");
        if ((lock.recordset[0]?.result ?? -1) < 0) throw new Error("Another app instance is applying the database schema; try again shortly.");
        await request().batch(`IF OBJECT_ID(N'dbo.schema_version', N'U') IS NULL
            CREATE TABLE dbo.schema_version (
                version INT NOT NULL CONSTRAINT pk_schema_version PRIMARY KEY,
                name NVARCHAR(200) NOT NULL,
                applied_at DATETIME2(3) NOT NULL CONSTRAINT df_schema_version_applied_at DEFAULT SYSUTCDATETIME()
            );`);
        const done = new Set((await request().query<{ version: number }>("SELECT version FROM dbo.schema_version")).recordset.map(row => row.version));
        const applied: string[] = [];
        for (const file of schema) {
            if (done.has(file.version)) continue;
            for (const batch of file.batches) await request().batch(batch);
            await request().input("version", sql.Int, file.version).input("name", sql.NVarChar(200), file.name)
                .query("INSERT INTO dbo.schema_version (version, name) VALUES (@version, @name)");
            applied.push(`${String(file.version).padStart(3, "0")}_${file.name}`);
        }
        await transaction.commit();
        return { version: Math.max(0, ...schema.map(file => file.version)), applied };
    } catch (error) {
        await transaction.rollback().catch(() => {});
        throw error;
    }
}
