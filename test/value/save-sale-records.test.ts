import assert from "node:assert/strict";
import test from "node:test";
import { readAnswers, saveRecords } from "../../scripts/value/save-sale-records.ts";
import { createMemorySalesRepository } from "../../server/db/sales-repository.ts";
import { readRecords } from "../../server/value/sale-records.ts";
import { savedSaleRecords } from "../../server/value/sales-db.ts";

const csv = "cardId,saleId,says,settled,gradedOnEbay\n1,10,nothing,Unlimited,no\n1,11,1st Edition,1st Edition,yes\n1,12,1st Edition,open,no\n1,13,nothing,other product,no\n1,14,nothing,open,yes\n";

test("saving eBay's edition answers: only what the app reads, counted before and after, an open answer left out, and read back by a lookup", async () => {
    const db = createMemorySalesRepository(), records = readAnswers(csv);
    assert.deepEqual(await saveRecords(records, db, false), { inFile: 4, before: 0, after: 0, wrong: 0 }, "a count saves nothing");
    assert.deepEqual(await saveRecords(records, db, true), { inFile: 4, before: 0, after: 4, wrong: 0 });
    assert.deepEqual(await saveRecords(records, db, true), { inFile: 4, before: 4, after: 4, wrong: 0 }, "saving again adds nothing");
    const [check] = await db.getSaleChecks("pkmnprices", ["11"], "printing");
    assert.deepEqual(check!.result, { edition: "first-edition", graded: true });
    assert.deepEqual(await readRecords([10, 12, 13, 14], ids => savedSaleRecords(ids, () => db)),
        new Map([[10, { edition: "unlimited", graded: false }], [13, { edition: null, graded: false, other: true }], [14, { edition: null, graded: true }]]));
});

test("saving eBay's edition answers stops at a line it can't read, and never replaces another source's check", async () => {
    assert.throws(() => readAnswers("saleId,settled\n1,Unlimited\n"), /gradedOnEbay/);
    assert.throws(() => readAnswers("saleId,settled,gradedOnEbay\nabc,Unlimited,no\n"), /Line 2/);
    assert.throws(() => readAnswers("saleId,settled,gradedOnEbay\n1,maybe,no\n"), /doesn't know/);
    const db = createMemorySalesRepository();
    await db.putSaleCheck({ source: "pkmnprices", sourceSaleId: "10", kind: "printing", model: "another", result: {} });
    await assert.rejects(saveRecords(readAnswers(csv), db, true), /another source/);
});
