import assert from "node:assert/strict";
import test from "node:test";
import { readAnswers, saveRecords } from "../../scripts/value/save-sale-records.ts";
import { createMemorySalesRepository } from "../../server/db/sales-repository.ts";
import { readRecords } from "../../server/value/sale-records.ts";
import { savedSaleRecords } from "../../server/value/sales-db.ts";

const csv = "saleId,says,settled,settledBy,reason,gradedOnEbay\n10,nothing,Unlimited,photo,,no\n11,1st Edition,1st Edition,field and text,,yes\n12,1st Edition,open,,,no\n13,nothing,other product,photo,reprint,no\n14,nothing,open,,,yes\n15,,this card,photo,,no\n16,,other product,photo,several cards,no\n";

test("saving eBay's edition answers: only what the app reads, counted before and after, an open answer left out, and read back by a lookup", async () => {
    const db = createMemorySalesRepository(), records = readAnswers(csv);
    assert.deepEqual(await saveRecords(records, db, false), { inFile: 6, before: 0, after: 0, wrong: 0 }, "a count saves nothing");
    assert.deepEqual(await saveRecords(records, db, true), { inFile: 6, before: 0, after: 6, wrong: 0 });
    assert.deepEqual(await saveRecords(records, db, true), { inFile: 6, before: 6, after: 6, wrong: 0 }, "saving again adds nothing");
    const [check] = await db.getSaleChecks("pkmnprices", ["11"], "printing");
    assert.deepEqual(check!.result, { edition: "first-edition", graded: true });
    assert.deepEqual(await readRecords([10, 12, 13, 14, 15, 16], ids => savedSaleRecords(ids, () => db)),
        new Map([[10, { edition: "unlimited", graded: false, shows: "this card" }], [13, { edition: null, graded: false, shows: "reprint" }], [14, { edition: null, graded: true }],
            [15, { edition: null, graded: false, shows: "this card" }], [16, { edition: null, graded: false, shows: "other" }]]));
});

test("saving eBay's edition answers stops at a line it can't read, and never replaces another source's check", async () => {
    assert.throws(() => readAnswers("saleId,settled\n1,Unlimited\n"), /settledBy/);
    assert.throws(() => readAnswers("saleId,settled,settledBy,reason,gradedOnEbay\nabc,Unlimited,,,no\n"), /Line 2/);
    assert.throws(() => readAnswers("saleId,settled,settledBy,reason,gradedOnEbay\n1,maybe,,,no\n"), /doesn't know/);
    const db = createMemorySalesRepository();
    await db.putSaleCheck({ source: "pkmnprices", sourceSaleId: "10", kind: "printing", model: "another", result: {} });
    await assert.rejects(saveRecords(readAnswers(csv), db, true), /another source/);
});
