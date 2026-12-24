// Sold sales and cached per-sale reads. Two implementations share this contract:
// the Azure SQL one (sql-sales-repository.ts) and an in-memory one for tests.
// Check value keeps its sales and title reads here (server/value/sales-db.ts).

export const CONDITION_LABELS = ["NM", "LP", "MP", "HP", "DMG"] as const;
export type ConditionLabel = typeof CONDITION_LABELS[number];
export const SALE_CHECK_KINDS = ["printing", "condition"] as const;
export type SaleCheckKind = typeof SALE_CHECK_KINDS[number];

export interface SoldSale {
    /** Catalog printing id (the card in one printing). */
    printingId: string;
    /** Where the sale came from, e.g. "ebay". With sourceSaleId it names the sale. */
    source: string;
    sourceSaleId: string;
    title: string;
    priceCents: number;
    shippingCents: number | null;
    currency: string;
    soldAt: Date;
    isSlab: boolean | null;
    grader: string | null;
    grade: number | null;
    conditionLabel: ConditionLabel | null;
    /** How the condition was decided, e.g. "title-words" or "model". */
    conditionSource: string | null;
    /** Set when the sale is kept but left out of values, with the reason. */
    excludedReason: string | null;
    /** The source's record as received. Must serialize to JSON. */
    raw: unknown;
}

export interface StoredSale extends SoldSale {
    createdAt: Date;
    updatedAt: Date;
}

export interface SaleCheck {
    source: string;
    sourceSaleId: string;
    kind: SaleCheckKind;
    model: string | null;
    result: unknown;
}

export interface StoredSaleCheck extends SaleCheck {
    createdAt: Date;
}

export interface SalesQuery {
    /** Only sales sold at or after this time. */
    since?: Date;
    /** Most rows to return, newest first. Default 1000, at most 5000. */
    limit?: number;
}

export interface SalesRepository {
    /** Inserts new sales and updates ones already saved (matched by source + sourceSaleId). */
    upsertSales(sales: readonly SoldSale[]): Promise<{ written: number }>;
    /** A printing's sales, newest first. */
    getSalesForPrinting(printingId: string, query?: SalesQuery): Promise<StoredSale[]>;
    getSaleCheck(source: string, sourceSaleId: string, kind: SaleCheckKind): Promise<StoredSaleCheck | undefined>;
    /** The saved reads of one kind for many sales, in one question; a sale without one is left out. */
    getSaleChecks(source: string, sourceSaleIds: readonly string[], kind: SaleCheckKind): Promise<StoredSaleCheck[]>;
    /** Saves a read, replacing an earlier one of the same kind for the same sale. */
    putSaleCheck(check: SaleCheck): Promise<void>;
}

function text(value: unknown, field: string, max: number): string {
    if (typeof value !== "string" || !value.trim()) throw new TypeError(`${field} is required.`);
    if (value.length > max) throw new TypeError(`${field} is longer than ${max} characters.`);
    return value;
}
function optionalText(value: unknown, field: string, max: number): string | null {
    return value === null || value === undefined ? null : text(value, field, max);
}
function cents(value: unknown, field: string): number {
    if (!Number.isSafeInteger(value) || (value as number) < 0 || (value as number) > 2_147_483_647) throw new TypeError(`${field} must be whole cents.`);
    return value as number;
}

export function validateSale(sale: SoldSale): SoldSale {
    if (!(sale.soldAt instanceof Date) || Number.isNaN(sale.soldAt.getTime())) throw new TypeError("soldAt must be a valid date.");
    if (!/^[A-Z]{3}$/.test(sale.currency)) throw new TypeError("currency must be a three-letter code such as USD.");
    if (sale.grade !== null && (typeof sale.grade !== "number" || sale.grade < 0 || sale.grade > 10 || Math.round(sale.grade * 10) !== sale.grade * 10)) {
        throw new TypeError("grade must be between 0 and 10 in tenths.");
    }
    if (sale.conditionLabel !== null && !CONDITION_LABELS.includes(sale.conditionLabel)) throw new TypeError("conditionLabel must be NM, LP, MP, HP or DMG.");
    if (sale.isSlab !== null && typeof sale.isSlab !== "boolean") throw new TypeError("isSlab must be true, false or null.");
    return {
        printingId: text(sale.printingId, "printingId", 128),
        source: text(sale.source, "source", 32),
        sourceSaleId: text(sale.sourceSaleId, "sourceSaleId", 128),
        title: text(sale.title, "title", 500),
        priceCents: cents(sale.priceCents, "priceCents"),
        shippingCents: sale.shippingCents === null ? null : cents(sale.shippingCents, "shippingCents"),
        currency: sale.currency,
        soldAt: new Date(sale.soldAt.getTime()),
        isSlab: sale.isSlab,
        grader: optionalText(sale.grader, "grader", 16),
        grade: sale.grade,
        conditionLabel: sale.conditionLabel,
        conditionSource: optionalText(sale.conditionSource, "conditionSource", 32),
        excludedReason: optionalText(sale.excludedReason, "excludedReason", 200),
        raw: sale.raw,
    };
}

export function validateSaleCheck(check: SaleCheck): SaleCheck {
    if (!SALE_CHECK_KINDS.includes(check.kind)) throw new TypeError("kind must be printing or condition.");
    if (check.result === undefined) throw new TypeError("result is required.");
    return {
        source: text(check.source, "source", 32),
        sourceSaleId: text(check.sourceSaleId, "sourceSaleId", 128),
        kind: check.kind,
        model: optionalText(check.model, "model", 64),
        result: check.result,
    };
}

export function salesLimit(query?: SalesQuery): number {
    const limit = query?.limit ?? 1000;
    if (!Number.isSafeInteger(limit) || limit < 1) throw new TypeError("limit must be a positive whole number.");
    return Math.min(limit, 5000);
}

/** For tests and for code that wants the same behavior without a database. */
export function createMemorySalesRepository(clock: () => Date = () => new Date()): SalesRepository {
    const sales = new Map<string, StoredSale>();
    const checks = new Map<string, StoredSaleCheck>();
    const saleKey = (source: string, id: string) => JSON.stringify([source, id]);
    const copy = <T>(value: T): T => structuredClone(value);
    return {
        async upsertSales(input) {
            const valid = input.map(validateSale);
            for (const sale of valid) {
                JSON.stringify(sale.raw ?? null);
                const key = saleKey(sale.source, sale.sourceSaleId);
                const now = clock();
                const earlier = sales.get(key);
                sales.set(key, { ...copy(sale), createdAt: earlier?.createdAt ?? now, updatedAt: now });
            }
            return { written: valid.length };
        },
        async getSalesForPrinting(printingId, query) {
            const limit = salesLimit(query);
            return [...sales.values()]
                .filter(sale => sale.printingId === printingId && (!query?.since || sale.soldAt >= query.since))
                .sort((a, b) => b.soldAt.getTime() - a.soldAt.getTime() || a.sourceSaleId.localeCompare(b.sourceSaleId))
                .slice(0, limit)
                .map(copy);
        },
        async getSaleCheck(source, sourceSaleId, kind) {
            const found = checks.get(JSON.stringify([source, sourceSaleId, kind]));
            return found && copy(found);
        },
        async getSaleChecks(source, sourceSaleIds, kind) {
            return sourceSaleIds.flatMap(id => { const found = checks.get(JSON.stringify([source, id, kind])); return found ? [copy(found)] : []; });
        },
        async putSaleCheck(input) {
            const check = validateSaleCheck(input);
            JSON.stringify(check.result);
            checks.set(JSON.stringify([check.source, check.sourceSaleId, check.kind]), { ...copy(check), createdAt: clock() });
        },
    };
}
