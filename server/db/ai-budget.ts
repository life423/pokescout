import sql from "mssql";
import { dbSettings } from "./config.ts";
import { getPool } from "./pool.ts";

export type Allocate = (day: string, need: number, limit: number) => Promise<{ allocated: number; granted: number }>;

// All processes compete for one row. Never retry an ambiguous commit: a lost
// response can only strand credit.
export const allocateDaily: Allocate = async (day, need, limit) => {
    const settings = dbSettings();
    if (!settings) throw Error("Shared spending database unavailable");
    const pool = await getPool(settings);
    // Admission and cold-start probes can be retried. Keep them physically
    // separate from the locked grant transaction, with no write statements.
    if (need === 0) {
        const read = await pool.request().input("day", sql.VarChar(10), day).query(`
            DECLARE @today date = CONVERT(date, SYSUTCDATETIME() AT TIME ZONE 'UTC' AT TIME ZONE 'Central Standard Time');
            IF @day <> CONVERT(varchar(10), @today, 23) THROW 50001, 'Budget day mismatch', 1;
            SELECT COALESCE((SELECT allocated FROM dbo.ai_daily_budget WHERE budget_day = @today), 0) AS allocated;
        `);
        return { allocated: Number(read.recordset[0].allocated), granted: 0 };
    }
    const result = await pool.request().input("day", sql.VarChar(10), day)
        .input("need", sql.BigInt, need).input("cap", sql.BigInt, limit).query(`
        SET XACT_ABORT ON;
        DECLARE @today date = CONVERT(date, SYSUTCDATETIME() AT TIME ZONE 'UTC' AT TIME ZONE 'Central Standard Time');
        IF @day <> CONVERT(varchar(10), @today, 23) THROW 50001, 'Budget day mismatch', 1;
        DECLARE @used bigint, @grant bigint = 0, @remaining bigint;
        BEGIN TRANSACTION;
        SELECT @used = allocated FROM dbo.ai_daily_budget WITH (UPDLOCK, HOLDLOCK) WHERE budget_day = @today;
        SET @remaining = @cap - COALESCE(@used, 0);
        IF @need > 0 AND @need <= @remaining
        BEGIN
            SET @grant = CASE WHEN @need >= 250000000 THEN @need
                WHEN @remaining < 250000000 THEN @remaining ELSE 250000000 END;
            IF @used IS NULL INSERT dbo.ai_daily_budget (budget_day, allocated) VALUES (@today, @grant);
            ELSE UPDATE dbo.ai_daily_budget SET allocated = allocated + @grant WHERE budget_day = @today;
        END;
        COMMIT TRANSACTION;
        SELECT COALESCE(@used, 0) + @grant AS allocated, @grant AS granted;
    `);
    const row = result.recordset[0];
    return { allocated: Number(row.allocated), granted: Number(row.granted) };
};

export type Release = (day: string, amount: number) => Promise<void>;

// Hands back money this process was granted and never set aside for a call. The
// caller forgets the amount before sending and never sends it twice, so a lost
// reply leaves it counted as spent. A finished day is left alone.
export const releaseDaily: Release = async (day, amount) => {
    const settings = dbSettings();
    if (!settings) throw Error("Shared spending database unavailable");
    const pool = await getPool(settings);
    await pool.request().input("day", sql.VarChar(10), day).input("amount", sql.BigInt, amount).query(`
        DECLARE @today date = CONVERT(date, SYSUTCDATETIME() AT TIME ZONE 'UTC' AT TIME ZONE 'Central Standard Time');
        UPDATE dbo.ai_daily_budget SET allocated = allocated - @amount
        WHERE budget_day = @today AND @day = CONVERT(varchar(10), @today, 23) AND @amount > 0 AND allocated >= @amount;
    `);
};

export type SpentDaily = (day: string) => Promise<number>;

/** What every process has really booked for a Central day, in USD, from the cost receipts they all save.
 * The shared row minus this is money set aside and not yet spent: calls on their way, unused shares a
 * process still holds, and shares stranded by a crash or a lost hand-back. Receipts reach the database a
 * few seconds after a call settles, so a busy moment can show a little extra set aside. */
export const spentDaily: SpentDaily = async day => {
    const settings = dbSettings();
    if (!settings) throw Error("Shared spending database unavailable");
    const pool = await getPool(settings);
    const result = await pool.request().input("day", sql.VarChar(10), day).query(`
        SELECT COALESCE(SUM(TRY_CAST(JSON_VALUE(payload,'$.actual') AS decimal(19,9))), 0) AS spent
        FROM dbo.ai_costs WHERE JSON_VALUE(payload,'$.budgetDay') = @day;
    `);
    return Number(result.recordset[0].spent);
};
