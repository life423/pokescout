import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type sql from "mssql";
import { createMarketArchive, unpackDay } from "../../server/movers/archive.ts";
import type { PriceHistory } from "../../server/movers/history.ts";
import { keepScanRows, saveScanRows } from "../../server/movers/scan-rows.ts";

const card = { external_ids: { tcgplayer: 42 }, variants: [{ language: "English", type: "raw", printing: "Holofoil", condition: "Near Mint", markets: [{ price: 30 }] }] };
const line: PriceHistory = { version: 1, days: ["2026-12-22", "2026-12-23", "2026-12-24"], prices: { "42|holofoil": [28, 29, 30], "7|normal": [null, 5, null] } };
const history = { async load() { return line; }, async save() {} };

/** Stands in for the table: the select lists it, anything else saves one row. */
function table(broken = false) {
    const rows = new Map<string, { source: string; rows: number; scan: Buffer }>(), saves: string[] = [];
    const request = () => {
        const given: Record<string, any> = {};
        return { input(name: string, _type: unknown, value: unknown) { given[name] = value; return this; }, async query(text: string) {
            if (broken) throw new Error("offline");
            if (text.startsWith("SELECT")) return { recordset: [...rows].map(([day, { source }]) => ({ day, source })) };
            saves.push(given.day);
            rows.set(given.day, { source: given.source, rows: given.rows, scan: given.scan });
            return { recordset: [] };
        } };
    };
    return { rows, saves, connect: async () => ({ request }) as unknown as sql.ConnectionPool };
}
async function files() {
    const directory = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "movers-rows-")), "days");
    const archive = createMarketArchive(directory);
    await archive.save("2026-12-24", [card]);
    return { directory, archive };
}

test("every day the database lacks is saved once, a full scan before a price line", async () => {
    const { directory, archive } = await files(), { rows, saves, connect } = table();
    assert.deepEqual(await saveScanRows({ directory, history, connect }), ["2026-12-24", "2026-12-22", "2026-12-23"]);
    assert.deepEqual([...rows].map(([day, row]) => [day, row.source, row.rows]), [["2026-12-24", "scan", 1], ["2026-12-22", "price-history", 1], ["2026-12-23", "price-history", 2]]);
    assert.deepEqual(rows.get("2026-12-24")!.scan, await fs.readFile(path.join(directory, "2026-12-24.json.gz")), "the file's own bytes");
    assert.deepEqual((await unpackDay(rows.get("2026-12-23")!.scan)).rows, [["42", "holofoil", "Near Mint", 29, null, null, null, null, null, null], ["7", "normal", "Near Mint", 5, null, null, null, null, null, null]]);
    assert.deepEqual(await saveScanRows({ directory, history, connect }), [], "nothing is saved twice");
    // A second scan of the same day, and a file for a day that only had its price line.
    assert.deepEqual(await saveScanRows({ scanned: "2026-12-24", directory, history, connect }), ["2026-12-24"]);
    await archive.save("2026-12-23", [card]);
    assert.deepEqual(await saveScanRows({ directory, history, connect }), ["2026-12-23"]);
    assert.equal(rows.get("2026-12-23")!.source, "scan");
    assert.equal(saves.length, 5);
});

test("a damaged file is skipped, and that day's price line is kept instead", async t => {
    const { directory } = await files(), { rows, connect } = table();
    t.mock.method(console, "error", () => {});
    await fs.writeFile(path.join(directory, "2026-12-22.json.gz"), "half a file");
    await saveScanRows({ directory, history, connect });
    assert.equal(rows.get("2026-12-22")!.source, "price-history");
    assert.equal(rows.get("2026-12-24")!.source, "scan");
});

test("without a database nothing happens, and a failure is only logged", async t => {
    assert.deepEqual(await saveScanRows({ history, connect: async () => null }), []);
    const errors = t.mock.method(console, "error", () => {}), { connect } = table(true);
    await keepScanRows("2026-12-24", () => saveScanRows({ history, connect }));
    assert.deepEqual(errors.mock.calls.map(call => call.arguments), [["movers-scans failed", { error: "offline" }]]);
});
