// Run on demand with Node --import tsx. Reads SQL allocation metadata only.
// The two samples are taken outside requests and contain no user content.
import { dbSettings } from "../server/db/config.ts";
import { startDatabase, stopDatabase } from "../server/db/index.ts";
import { getPool } from "../server/db/pool.ts";

try {
    const settings = dbSettings();
    if (!settings || !await startDatabase()) throw new Error("Database unavailable");
    const pool = await getPool(settings);
    const result = await pool.request().query(`
        DECLARE @at datetime2(3)=SYSUTCDATETIME();
        INSERT dbo.observation_storage(measured_at,table_name,rows_count,reserved_kb,used_kb)
        SELECT @at, t.name, SUM(CASE WHEN p.index_id IN (0,1) THEN p.row_count ELSE 0 END),
          SUM(p.reserved_page_count)*8, SUM(p.used_page_count)*8
        FROM sys.tables t JOIN sys.dm_db_partition_stats p ON p.object_id=t.object_id
        WHERE t.schema_id=SCHEMA_ID('dbo') AND t.name IN (
            'sold_sales','sale_checks','photo_grades_saved','catalog_photo_mismatches',
            'shared_assessments','seller_erasure','grade_erasure','grade_results','listing_verdicts','search_runs','search_decisions','catalog_photo_labels','scan_identifications','value_snapshots','movers_daily','auction_predictions','ai_costs','ebay_listing_history')
        GROUP BY t.name;
        SELECT measured_at,table_name,rows_count,reserved_kb,used_kb FROM dbo.observation_storage
        WHERE measured_at IN (@at,(SELECT MIN(measured_at) FROM dbo.observation_storage))
        ORDER BY measured_at,used_kb DESC;
        SELECT measured_at,SUM(used_kb) AS used_kb,SUM(reserved_kb) AS reserved_kb FROM dbo.observation_storage
        GROUP BY measured_at ORDER BY measured_at;
    `);
    for (const rows of result.recordsets) console.table(rows);
} finally {
    await stopDatabase();
}
