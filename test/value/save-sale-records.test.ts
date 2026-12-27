import assert from "node:assert/strict";
import test from "node:test";
import { readAnswers, saveRecords } from "../../scripts/value/save-sale-records.ts";
import { createMemorySalesRepository } from "../../server/db/sales-repository.ts";
import { readRecords } from "../../server/value/sale-records.ts";
import { savedSaleRecords } from "../../server/value/sales-db.ts";

const csv = "cardId,saleId,says,field,conflict,gradedOnEbay\n1,10,Unlimited,eBay Features,no,no\n1,11,1st Edition,seller text,no,yes\n1,12,nothing,,no,not given\n1,13,conflicting,,yes,no\n";

test("saving eBay's edition answers: only the edition and graded, counted before and after, a gone listing left out, and read back by a lookup", async () => {
    const db = createMemorySalesRepository(), records = readAnswers(csv);
    assert.deepEqual(await saveRecords(records, db, false), { inFile: 3, before: 0, after: 0, wrong: 0 }, "a count saves nothing");
    assert.deepEqual(await saveRecords(records, db, true), { inFile: 3, before: 0, after: 3, wrong: 0 });
    assert.deepEqual(await saveRecords(records, db, true), { inFile: 3, before: 3, after: 3, wrong: 0 }, "saving again adds nothing");
    const [check] = await db.getSaleChecks("pkmnprices", ["11"], "printing");
    assert.deepEqual(check!.result, { edition: "first-edition", graded: true });
    assert.deepEqual(await readRecords([10, 12, 13], ids => savedSaleRecords(ids, () => db)),
        new Map([[10, { edition: "unlimited", graded: false }], [13, { edition: null, graded: false }]]));
});

test("saving eBay's edition answers stops at a line it can't read, and never replaces another source's check", async () => {
    assert.throws(() => readAnswers("saleId,says\n1,Unlimited\n"), /gradedOnEbay/);
    assert.throws(() => readAnswers("saleId,says,gradedOnEbay\nabc,Unlimited,no\n"), /Line 2/);
    const db = createMemorySalesRepository();
    await db.putSaleCheck({ source: "pkmnprices", sourceSaleId: "10", kind: "printing", model: "another", result: {} });
    await assert.rejects(saveRecords(readAnswers(csv), db, true), /another source/);
});
