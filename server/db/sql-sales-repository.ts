import sql from "mssql";
import { withDbRetry, type RetryOptions } from "./retry.ts";
import {
    salesLimit, validateSale, validateSaleCheck,
    type ConditionLabel, type SaleCheckKind, type SalesRepository, type SoldSale, type StoredSale, type StoredSaleCheck,
} from "./sales-repository.ts";

const BATCH_SIZE = 200;

interface SaleRow {
    printing_id: string; source: string; source_sale_id: string; title: string;
    price_cents: number; shipping_cents: number | null; currency: string; sold_at: Date;
    is_slab: boolean | null; grader: string | null; grade: number | null;
    condition_label: string | null; condition_source: string | null; excluded_reason: string | null;
    raw_json: string | null; created_at: Date; updated_at: Date;
}

const UPSERT_SALES = `
MERGE dbo.sold_sales WITH (HOLDLOCK) AS target
USING (
    SELECT * FROM OPENJSON(@rows) WITH (
        printing_id NVARCHAR(128) '$.printingId',
        source NVARCHAR(32) '$.source',
        source_sale_id NVARCHAR(128) '$.sourceSaleId',
        title NVARCHAR(500) '$.title',
        price_cents INT '$.priceCents',
        shipping_cents INT '$.shippingCents',
        currency CHAR(3) '$.currency',
        sold_at DATETIME2(0) '$.soldAt',
        is_slab BIT '$.isSlab',
        grader NVARCHAR(16) '$.grader',
        grade DECIMAL(3, 1) '$.grade',
        condition_label VARCHAR(3) '$.conditionLabel',
        condition_source NVARCHAR(32) '$.conditionSource',
        excluded_reason NVARCHAR(200) '$.excludedReason',
        raw_json NVARCHAR(MAX) '$.rawJson'
    )
) AS incoming
ON target.source = incoming.source AND target.source_sale_id = incoming.source_sale_id
WHEN MATCHED THEN UPDATE SET
    printing_id = incoming.printing_id, title = incoming.title, price_cents = incoming.price_cents,
    shipping_cents = incoming.shipping_cents, currency = incoming.currency, sold_at = incoming.sold_at,
    is_slab = incoming.is_slab, grader = incoming.grader, grade = incoming.grade,
    condition_label = incoming.condition_label, condition_source = incoming.condition_source,
    excluded_reason = incoming.excluded_reason, raw_json = incoming.raw_json, updated_at = SYSUTCDATETIME()
WHEN NOT MATCHED THEN INSERT (
    printing_id, source, source_sale_id, title, price_cents, shipping_cents, currency, sold_at,
    is_slab, grader, grade, condition_label, condition_source, excluded_reason, raw_json
) VALUES (
    incoming.printing_id, incoming.source, incoming.source_sale_id, incoming.title, incoming.price_cents,
    incoming.shipping_cents, incoming.currency, incoming.sold_at, incoming.is_slab, incoming.grader,
    incoming.grade, incoming.condition_label, incoming.condition_source, incoming.excluded_reason, incoming.raw_json
);`;

const PUT_CHECK = `
MERGE dbo.sale_checks WITH (HOLDLOCK) AS target
USING (SELECT @source AS source, @sourceSaleId AS source_sale_id, @kind AS check_kind) AS incoming
ON target.source = incoming.source AND target.source_sale_id = incoming.source_sale_id AND target.check_kind = incoming.check_kind
WHEN MATCHED THEN UPDATE SET model = @model, result_json = @result, created_at = SYSUTCDATETIME()
WHEN NOT MATCHED THEN INSERT (source, source_sale_id, check_kind, model, result_json)
    VALUES (@source, @sourceSaleId, @kind, @model, @result);`;

/** Whole seconds, no zone suffix: the form OPENJSON converts to DATETIME2 without guessing. */
function sqlUtc(date: Date): string {
    return new Date(Math.floor(date.getTime() / 1000) * 1000).toISOString().slice(0, 19);
}

function toRow(sale: SoldSale) {
    const rawJson = sale.raw === undefined ? null : JSON.stringify(sale.raw);
    return { ...sale, raw: undefined, soldAt: sqlUtc(sale.soldAt), rawJson };
}

function fromRow(row: SaleRow): StoredSale {
    return {
        printingId: row.printing_id, source: row.source, sourceSaleId: row.source_sale_id, title: row.title,
        priceCents: row.price_cents, shippingCents: row.shipping_cents, currency: row.currency.trim(), soldAt: row.sold_at,
        isSlab: row.is_slab, grader: row.grader, grade: row.grade === null ? null : Number(row.grade),
        conditionLabel: row.condition_label as ConditionLabel | null, conditionSource: row.condition_source,
        excludedReason: row.excluded_reason, raw: row.raw_json === null ? undefined : JSON.parse(row.raw_json),
        createdAt: row.created_at, updatedAt: row.updated_at,
    };
}

export function createSqlSalesRepository(pool: () => Promise<sql.ConnectionPool>, retry: RetryOptions = {}): SalesRepository {
    const run = <T>(work: (connection: sql.ConnectionPool) => Promise<T>) => withDbRetry(async () => work(await pool()), retry);
    return {
        async upsertSales(input) {
            // The last copy of a sale wins, as it would one row at a time.
            const unique = new Map<string, SoldSale>();
            for (const sale of input.map(validateSale)) unique.set(JSON.stringify([sale.source, sale.sourceSaleId]), sale);
            const rows = [...unique.values()].map(toRow);
            for (let start = 0; start < rows.length; start += BATCH_SIZE) {
                const batch = JSON.stringify(rows.slice(start, start + BATCH_SIZE));
                await run(connection => connection.request().input("rows", sql.NVarChar(sql.MAX), batch).query(UPSERT_SALES));
            }
            return { written: rows.length };
        },
        async getSalesForPrinting(printingId, query) {
            const limit = salesLimit(query);
            const result = await run(connection => {
                const request = connection.request().input("printingId", sql.NVarChar(128), printingId).input("limit", sql.Int, limit);
                if (query?.since) request.input("since", sql.DateTime2(0), query.since);
                return request.query<SaleRow>(`SELECT TOP (@limit) printing_id, source, source_sale_id, title, price_cents, shipping_cents,
                        currency, sold_at, is_slab, grader, grade, condition_label, condition_source, excluded_reason, raw_json, created_at, updated_at
                    FROM dbo.sold_sales WHERE printing_id = @printingId${query?.since ? " AND sold_at >= @since" : ""}
                    ORDER BY sold_at DESC, source_sale_id`);
            });
            return result.recordset.map(fromRow);
        },
        async getSaleCheck(source, sourceSaleId, kind: SaleCheckKind) {
            const result = await run(connection => connection.request()
                .input("source", sql.NVarChar(32), source).input("sourceSaleId", sql.NVarChar(128), sourceSaleId).input("kind", sql.VarChar(16), kind)
                .query<{ model: string | null; result_json: string; created_at: Date }>(
                    "SELECT model, result_json, created_at FROM dbo.sale_checks WHERE source = @source AND source_sale_id = @sourceSaleId AND check_kind = @kind"));
            const row = result.recordset[0];
            if (!row) return undefined;
            const check: StoredSaleCheck = { source, sourceSaleId, kind, model: row.model, result: JSON.parse(row.result_json), createdAt: row.created_at };
            return check;
        },
        async getSaleChecks(source, sourceSaleIds, kind: SaleCheckKind) {
            if (!sourceSaleIds.length) return [];
            const result = await run(connection => connection.request()
                .input("source", sql.NVarChar(32), source).input("ids", sql.NVarChar(sql.MAX), JSON.stringify(sourceSaleIds)).input("kind", sql.VarChar(16), kind)
                .query<{ source_sale_id: string; model: string | null; result_json: string; created_at: Date }>(
                    `SELECT c.source_sale_id, c.model, c.result_json, c.created_at FROM OPENJSON(@ids) WITH (id NVARCHAR(128) '$') wanted
                    JOIN dbo.sale_checks c ON c.source = @source AND c.source_sale_id = wanted.id AND c.check_kind = @kind`));
            return result.recordset.map(row => ({ source, sourceSaleId: row.source_sale_id, kind, model: row.model, result: JSON.parse(row.result_json), createdAt: row.created_at }));
        },
        async putSaleCheck(input) {
            const check = validateSaleCheck(input);
            const resultJson = JSON.stringify(check.result);
            await run(connection => connection.request()
                .input("source", sql.NVarChar(32), check.source).input("sourceSaleId", sql.NVarChar(128), check.sourceSaleId)
                .input("kind", sql.VarChar(16), check.kind).input("model", sql.NVarChar(64), check.model)
                .input("result", sql.NVarChar(sql.MAX), resultJson).query(PUT_CHECK));
        },
    };
}
