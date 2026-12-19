import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { dbSettings } from "../../server/db/config.ts";
import { isTransientDbError, withDbRetry } from "../../server/db/retry.ts";
import { loadSchemaFiles, splitBatches } from "../../server/db/migrate.ts";
import { createMemorySalesRepository, validateSale, type SoldSale } from "../../server/db/sales-repository.ts";
import { getSalesRepository, inBackground, startDatabase } from "../../server/db/index.ts";

const sale = (overrides: Partial<SoldSale> = {}): SoldSale => ({
    printingId: "base1-4-unlimited", source: "ebay", sourceSaleId: "1001", title: "Charizard Base Set 4/102 NM",
    priceCents: 32_500, shippingCents: 500, currency: "USD", soldAt: new Date("2026-12-01T18:30:00Z"),
    isSlab: false, grader: null, grade: null, conditionLabel: "NM", conditionSource: "title-words", excludedReason: null,
    raw: { itemId: "1001", price: "325.00" }, ...overrides,
});

test("settings: unset server means no database; short names gain the Azure suffix", () => {
    assert.equal(dbSettings({}), undefined);
    assert.equal(dbSettings({ POKESCOUT_SQL_SERVER: "  " }), undefined);
    assert.deepEqual(dbSettings({ POKESCOUT_SQL_SERVER: "sql-pokescout-centralus" }),
        { server: "sql-pokescout-centralus.database.windows.net", database: "pokescout" });
    assert.deepEqual(dbSettings({ POKESCOUT_SQL_SERVER: "sql-x.database.windows.net", POKESCOUT_SQL_DATABASE: "other" }),
        { server: "sql-x.database.windows.net", database: "other" });
    assert.throws(() => dbSettings({ POKESCOUT_SQL_SERVER: "evil.example.com" }), /Azure SQL server name/);
    assert.throws(() => dbSettings({ POKESCOUT_SQL_SERVER: "sql-x", POKESCOUT_SQL_DATABASE: "a;drop" }), /not a valid database/);
});

test("settings: test runs stay off the real database even when .env names it", () => {
    assert.equal(dbSettings({ POKESCOUT_SQL_SERVER: "sql-x", NODE_TEST_CONTEXT: "child-v8" }), undefined);
    assert.ok(dbSettings({ POKESCOUT_SQL_SERVER: "sql-x", NODE_TEST_CONTEXT: "child-v8", POKESCOUT_SQL_TEST: "1" }));
});

test("with no database configured the app's hooks do nothing", async () => {
    assert.equal(await startDatabase(), undefined);
    assert.equal(getSalesRepository(), undefined);
    let ran = false;
    inBackground("noop", async () => { ran = true; });
    assert.equal(ran, false);
});

test("a paused or waking database counts as transient; real errors do not", () => {
    assert.ok(isTransientDbError({ number: 40613, message: "Database 'pokescout' on server 'x' is not currently available." }));
    assert.ok(isTransientDbError({ code: "ELOGIN", message: "Login failed", originalError: { info: { number: 40613 } } }));
    assert.ok(isTransientDbError({ code: "ESOCKET", message: "Connection lost" }));
    assert.ok(isTransientDbError(new Error("Database is not currently available. Please retry the connection later.")));
    assert.ok(!isTransientDbError({ number: 2627, message: "Violation of UNIQUE KEY constraint" }));
    assert.ok(!isTransientDbError({ number: 18456, message: "Login failed for user" }));
    assert.ok(!isTransientDbError(null));
});

test("retry waits out a wake-up and gives up on other errors at once", async () => {
    const waits: number[] = [];
    let calls = 0;
    const value = await withDbRetry(async () => {
        calls += 1;
        if (calls < 3) throw Object.assign(new Error("not currently available"), { number: 40613 });
        return "ok";
    }, { delaysMs: [10, 20, 30], sleep: async ms => { waits.push(ms); } });
    assert.equal(value, "ok");
    assert.deepEqual(waits, [10, 20]);

    calls = 0;
    await assert.rejects(withDbRetry(async () => { calls += 1; throw Object.assign(new Error("duplicate"), { number: 2627 }); },
        { delaysMs: [1], sleep: async () => {} }), /duplicate/);
    assert.equal(calls, 1);

    calls = 0;
    await assert.rejects(withDbRetry(async () => { calls += 1; throw Object.assign(new Error("paused"), { number: 40613 }); },
        { delaysMs: [1, 1], sleep: async () => {} }), /paused/);
    assert.equal(calls, 3);
});

test("schema scripts split on GO lines only", () => {
    assert.deepEqual(splitBatches("CREATE TABLE a (x INT);\nGO\nCREATE INDEX i ON a (x);\r\n  go  \r\nSELECT 'GOAT';\nGO;\n"),
        ["CREATE TABLE a (x INT);", "CREATE INDEX i ON a (x);", "SELECT 'GOAT';"]);
});

test("the shipped schema files are numbered in order and create both tables", async () => {
    const files = await loadSchemaFiles();
    assert.deepEqual(files.map(file => file.version), files.map((_file, index) => index + 1));
    const first = files[0]!;
    assert.equal(first.name, "sales");
    const all = first.batches.join("\n");
    assert.match(all, /CREATE TABLE dbo\.sold_sales/);
    assert.match(all, /UNIQUE \(source, source_sale_id\)/);
    assert.match(all, /ISJSON\(raw_json\) = 1/);
    assert.match(all, /CREATE TABLE dbo\.sale_checks/);
    assert.match(all, /UNIQUE \(source, source_sale_id, check_kind\)/);
});

test("schema loading rejects gaps and badly named files", async () => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pokescout-schema-"));
    try {
        await fs.writeFile(path.join(directory, "001_a.sql"), "SELECT 1;");
        await fs.writeFile(path.join(directory, "003_c.sql"), "SELECT 3;");
        await assert.rejects(loadSchemaFiles(directory), /without gaps/);
        await fs.rm(path.join(directory, "003_c.sql"));
        await fs.writeFile(path.join(directory, "2-bad.sql"), "SELECT 2;");
        await assert.rejects(loadSchemaFiles(directory), /must be named/);
    } finally { await fs.rm(directory, { recursive: true, force: true }); }
});

test("sale validation keeps cents whole and conditions on the five-step scale", () => {
    assert.equal(validateSale(sale()).priceCents, 32_500);
    assert.throws(() => validateSale(sale({ priceCents: 325.5 })), /whole cents/);
    assert.throws(() => validateSale(sale({ priceCents: -1 })), /whole cents/);
    assert.throws(() => validateSale(sale({ currency: "usd" })), /three-letter/);
    assert.throws(() => validateSale(sale({ conditionLabel: "EX" as never })), /NM, LP, MP, HP or DMG/);
    assert.throws(() => validateSale(sale({ grade: 9.25 })), /tenths/);
    assert.throws(() => validateSale(sale({ soldAt: new Date("nope") })), /valid date/);
    assert.throws(() => validateSale(sale({ sourceSaleId: "" })), /sourceSaleId is required/);
    assert.equal(validateSale(sale({ isSlab: true, grader: "PSA", grade: 9.5 })).grade, 9.5);
});

test("memory repository: upsert matches on source + sale id and reads newest first", async () => {
    let tick = 0;
    const repo = createMemorySalesRepository(() => new Date(Date.UTC(2026, 11, 18, 0, 0, tick++)));
    assert.deepEqual(await repo.upsertSales([
        sale(),
        sale({ sourceSaleId: "1002", soldAt: new Date("2026-12-05T00:00:00Z"), priceCents: 30_000 }),
        sale({ sourceSaleId: "1003", printingId: "base1-4-shadowless" }),
    ]), { written: 3 });
    await repo.upsertSales([sale({ priceCents: 33_000, conditionLabel: "LP" })]);

    const rows = await repo.getSalesForPrinting("base1-4-unlimited");
    assert.deepEqual(rows.map(row => row.sourceSaleId), ["1002", "1001"]);
    const updated = rows[1]!;
    assert.equal(updated.priceCents, 33_000);
    assert.equal(updated.conditionLabel, "LP");
    assert.ok(updated.updatedAt > updated.createdAt, "an update keeps the first saved time");

    assert.deepEqual((await repo.getSalesForPrinting("base1-4-unlimited", { since: new Date("2026-12-03T00:00:00Z") })).map(row => row.sourceSaleId), ["1002"]);
    assert.equal((await repo.getSalesForPrinting("base1-4-unlimited", { limit: 1 })).length, 1);
    assert.deepEqual(await repo.getSalesForPrinting("nothing"), []);

    rows[0]!.title = "changed by caller";
    assert.notEqual((await repo.getSalesForPrinting("base1-4-unlimited"))[0]!.title, "changed by caller");
});

test("memory repository: one cached read per sale and kind, replaced when saved again", async () => {
    const repo = createMemorySalesRepository();
    assert.equal(await repo.getSaleCheck("ebay", "1001", "condition"), undefined);
    await repo.putSaleCheck({ source: "ebay", sourceSaleId: "1001", kind: "condition", model: "luna", result: { label: "NM", isSlab: false } });
    await repo.putSaleCheck({ source: "ebay", sourceSaleId: "1001", kind: "printing", model: null, result: { printing: "unlimited" } });
    await repo.putSaleCheck({ source: "ebay", sourceSaleId: "1001", kind: "condition", model: "luna", result: { label: "LP", isSlab: false } });
    assert.deepEqual((await repo.getSaleCheck("ebay", "1001", "condition"))?.result, { label: "LP", isSlab: false });
    assert.deepEqual((await repo.getSaleCheck("ebay", "1001", "printing"))?.result, { printing: "unlimited" });
    await assert.rejects(repo.putSaleCheck({ source: "ebay", sourceSaleId: "1001", kind: "photo" as never, model: null, result: {} }), /printing or condition/);
});
