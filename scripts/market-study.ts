// Read-only. Run with the app's normal database environment:
// node --import tsx scripts/market-study.ts
// Sale coverage depends on later normal Find and Value lookups. A missing result
// means no observed comparable sale, never evidence that nothing sold.
import { dbSettings } from "../server/db/config.ts";
import { getPool, closePool } from "../server/db/pool.ts";
import { scoreForecasts, type Forecast, type Observation } from "../server/value/market-calibration.ts";
import { verifiedSales } from "../server/value/market-evidence.ts";
import type { SoldSale } from "../shared/market-value.ts";

const config = dbSettings();
if (!config) throw Error("Market study needs the app database");
try {
    const pool = await getPool(config);
    const result = await pool.request().query<{ forecast: string; source: string }>(`
        SELECT JSON_QUERY(payload,'$.marketStudy') AS forecast, 'find' AS source
        FROM dbo.search_runs
        WHERE recorded_at >= DATEADD(day,-90,SYSUTCDATETIME())
          AND JSON_VALUE(payload,'$.marketStudy.version') = '1'
        UNION ALL
        SELECT JSON_QUERY(payload,'$.marketStudy'), 'replay' FROM dbo.value_snapshots
        WHERE recorded_at >= DATEADD(day,-90,SYSUTCDATETIME())
          AND JSON_VALUE(payload,'$.kind') = 'raw-study'
          AND JSON_VALUE(payload,'$.marketStudy.version') = '1'`);
    const find: Forecast[] = [], replay: Forecast[] = [];
    for (const row of result.recordset) (row.source === "find" ? find : replay).push(JSON.parse(row.forecast));
    const forecasts = [...find, ...replay];
    const days = new Date().toISOString().slice(0,10);
    const cards = new Map(forecasts.map(f => [JSON.stringify(f.printing), f.printing]));
    const ids = [...new Set([...cards.values()].map(p => p.catalogId + ":" + p.variant))];
    const byCard = new Map<string, SoldSale[]>();
    if (ids.length) {
        const rows = await pool.request().input("ids",JSON.stringify(ids))
            .query<{ printing_id: string; raw_json: string }>(`
                SELECT printing_id, raw_json FROM dbo.sold_sales
                WHERE source='pkmnprices' AND currency='USD' AND is_slab=0 AND raw_json IS NOT NULL
                  AND sold_at >= DATEADD(day,-91,SYSUTCDATETIME())
                  AND sold_at < CONVERT(date,SYSUTCDATETIME())
                  AND printing_id IN (SELECT value FROM OPENJSON(@ids))`);
        for (const row of rows.recordset) {
            const key = row.printing_id.toLowerCase();
            const batch = byCard.get(key) ?? [];
            batch.push(JSON.parse(row.raw_json));
            byCard.set(key,batch);
        }
    }
    const sales: Observation[] = [];
    // Use PKMNPrices' own sale ID on both paths so the same transaction can
    // never gain extra weight by also appearing in an ordinary Value lookup.
    if (ids.length) {
        const found = await pool.request().input("ids",JSON.stringify(ids)).query<{ sale: string }>(`
            SELECT JSON_QUERY(payload,'$.sale') AS sale FROM dbo.value_snapshots
            WHERE recorded_at >= DATEADD(day,-91,SYSUTCDATETIME())
              AND JSON_VALUE(payload,'$.kind') = 'find-paid-sale'
              AND CONCAT(JSON_VALUE(payload,'$.sale.printing.catalogId'), ':', JSON_VALUE(payload,'$.sale.printing.variant'))
                  IN (SELECT value FROM OPENJSON(@ids))`);
        for (const row of found.recordset) sales.push(JSON.parse(row.sale));
    }
    for (const p of cards.values()) {
        const rows = byCard.get((p.catalogId + ":" + p.variant).toLowerCase()) ?? [];
        for (const sale of verifiedSales(p,rows)) {
            if (sale.condition && sale.condition !== "unknown") sales.push({
                printing:p, day:sale.soldOn, price:sale.price, condition:sale.condition,
                id:String(sale.id)
            });
        }
    }
    const score = (fs: Forecast[]) => scoreForecasts(fs,sales,days);
    const strict = find.filter(f => !f.coverage || f.coverage === "strict");
    console.log(JSON.stringify({ before: days, strict: score(strict),
        corroborated: score(strict.filter(f => f.sales >= 5 && f.sellers >= 2)),
        twoView: score(find.filter(f => f.coverage === "two-view")),
        replay: score(replay) }, null, 2));
} finally {
    await closePool();
}
