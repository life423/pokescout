import "dotenv/config";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { getSalesRepository, type SalesRepository } from "../../server/db/index.ts";
import { closePool } from "../../server/db/pool.ts";
import type { SaleRecord } from "../../server/value/sale-records.ts";
import { RECORD_SOURCE, SALE_SOURCE } from "../../server/value/sales-db.ts";

// Saves what eBay's own records say about sold listings (server/value/sale-records.ts): the sale's number, its edition and whether it
// is graded. Nothing else in the file is saved. Without --save it only counts.
//   node --import tsx scripts/value/save-sale-records.ts C:\some\answers.csv [--save]
// The file's columns: saleId, says (Unlimited, 1st Edition, Shadowless; anything else names no edition), gradedOnEbay (yes, no, or
// anything else for a listing that is gone). A gone listing told us nothing, so it isn't saved and its sale stays in doubt.
const EDITIONS: Record<string, SaleRecord["edition"]> = { "Unlimited": "unlimited", "1st Edition": "first-edition", "Shadowless": "shadowless" };

export function readAnswers(text: string): Map<number, SaleRecord> {
    const [head = "", ...lines] = text.replace(/^\uFEFF/, "").split(/\r?\n/).filter(line => line.trim()), columns = head.split(",");
    const [id, says, graded] = ["saleId", "says", "gradedOnEbay"].map(name => {
        const index = columns.indexOf(name);
        if (index < 0) throw Error(`The file has no ${name} column.`);
        return index;
    }) as [number, number, number];
    return new Map(lines.flatMap((line, index) => {
        const cells = line.split(","), saleId = Number(cells[id]);
        if (cells.length !== columns.length || !Number.isSafeInteger(saleId) || saleId <= 0) throw Error(`Line ${index + 2} can't be read.`);
        if (!["yes", "no"].includes(cells[graded]!)) return [];
        return [[saleId, { edition: EDITIONS[cells[says]!] ?? null, graded: cells[graded] === "yes" }] as const];
    }));
}

export async function saveRecords(records: ReadonlyMap<number, SaleRecord>, db: SalesRepository, save: boolean) {
    const ids = [...records.keys()].map(String), held = () => db.getSaleChecks(SALE_SOURCE, ids, "printing");
    const before = await held(), others = before.filter(check => check.model !== RECORD_SOURCE);
    if (others.length) throw Error(`${others.length} of these sales already have a printing check from another source. Nothing was saved.`);
    if (save) for (const [saleId, { edition, graded }] of records)
        await db.putSaleCheck({ source: SALE_SOURCE, sourceSaleId: String(saleId), kind: "printing", model: RECORD_SOURCE, result: { edition, graded } });
    const after = await held(), wrong = save ? after.filter(check => JSON.stringify(check.result) !== JSON.stringify(records.get(Number(check.sourceSaleId)))).length : 0;
    return { inFile: records.size, before: before.length, after: after.length, wrong };
}

async function main() {
    const [file, flag] = process.argv.slice(2), db = getSalesRepository();
    if (!file) throw Error("Give the answers file.");
    if (!db) throw Error("Set POKESCOUT_SQL_SERVER first.");
    const counts = await saveRecords(readAnswers(readFileSync(file, "utf8")), db, flag === "--save");
    console.log(JSON.stringify(counts));
    if (flag === "--save" && (counts.after !== counts.inFile || counts.wrong)) throw Error("Not every record was saved as it is in the file.");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
    main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; }).finally(closePool);
