import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import sql from "mssql";
import { AUCTIONED_SALES } from "../../server/db/predictions.ts";
import { applySchema } from "../../server/db/migrate.ts";
import { MAX_AUCTION_HOURS } from "../../shared/auctions/types.ts";

// Needs a practice SQL Server on this computer, never a real one. erase-deleted.test.ts says how to start it.
const password = process.env.POKESCOUT_PRACTICE_SQL;
const hash = (text: string) => createHash("sha256").update(text).digest("hex");
const open = (database: string) => new sql.ConnectionPool({ server: "127.0.0.1", port: 11433, user: "sa", password, database, options: { trustServerCertificate: true } }).connect();

test("a forecast settles from the one sale of its auction, up to the longest search ahead", { skip: !password && "needs a practice SQL Server" }, async () => {
    const master = await open("master");
    const drop = "IF DB_ID('practice_predictions') IS NOT NULL BEGIN ALTER DATABASE practice_predictions SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE practice_predictions; END;";
    await master.request().batch(`${drop} CREATE DATABASE practice_predictions`);
    const pool = await open("practice_predictions");
    try {
        await applySchema(pool);
        const seen = Date.parse("2026-12-01T23:30:00Z"), day = (after: number) => new Date(Date.parse("2026-12-01") + after * 86_400_000).toISOString().slice(0, 10);
        let id = 0;
        const sale = (item: string, soldOn: string, price: number, type = "auction", printing = "pkmnprices-1:Holofoil") => pool.request().query(`
            INSERT dbo.sold_sales(printing_id,source,source_sale_id,title,price_cents,currency,sold_at,is_slab,raw_json)
            VALUES('${printing}','pkmnprices','${++id}',N'Test card',${price},'USD','${soldOn}',0,'{"itemId":"${item}","saleType":"${type}"}')`);
        const forecast = (item: string) => pool.request().query(`
            INSERT dbo.auction_predictions(row_key,recorded_at,search_id,item_id,seller_key,payload)
            VALUES('${hash(item)}','${new Date(seen).toISOString().slice(0, 19)}','search','${item}','${hash("seller")}','{"catalogId":"pkmnprices-1"}')`);
        const last = day(Math.floor((seen - Date.parse("2026-12-01") + MAX_AUCTION_HOURS * 3_600_000) / 86_400_000));
        const cases: [string, string][] = [["100000000001", day(0)], ["100000000002", day(3)], ["100000000003", last], ["100000000004", day(12)], ["100000000005", day(-2)]];
        for (const [item, soldOn] of cases) { await forecast(item); await sale(item, soldOn, 5000); }
        // Two sales, a fixed price sale and another printing's sale say nothing.
        for (const item of ["100000000006", "100000000007", "100000000008"]) await forecast(item);
        await sale("100000000006", day(1), 5000); await sale("100000000006", day(5), 6000);
        await sale("100000000007", day(3), 5000, "fixed_price");
        await sale("100000000008", day(3), 5000, "auction", "pkmnprices-12:Holofoil");
        const { recordset } = await pool.request().query("SELECT item_id, price_cents FROM dbo.prediction_results ORDER BY item_id");
        assert.deepEqual(recordset.map(row => row.price_cents), [5000, 5000, 5000, null, null, null, null, null]);

        // Measuring auctions reads every recent sale of a printing that had one, and none of a printing that didn't.
        const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
        await pool.request().query("DELETE dbo.sold_sales");
        await sale("1", ago(5), 5000, "auction", "pkmnprices-2:Holofoil"); await sale("2", ago(120), 5000, "fixed_price", "pkmnprices-2:Holofoil");
        await sale("3", ago(200), 5000, "auction", "pkmnprices-2:Holofoil"); await sale("4", ago(5), 5000, "fixed_price", "pkmnprices-3:Holofoil");
        await sale("5", ago(5), 5000, "auction", "pkmnprices-4");
        const read = await pool.request().query(AUCTIONED_SALES);
        assert.deepEqual(read.recordset.map(row => JSON.parse(row.raw_json).itemId).sort(), ["1", "2"]);
    } finally {
        await pool.close();
        await master.request().batch(drop);
        await master.close();
    }
});
