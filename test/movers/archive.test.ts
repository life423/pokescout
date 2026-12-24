import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { archiveRows, createMarketArchive } from "../../server/movers/archive.ts";
import type { JustTcgCard } from "../../server/movers/scan.ts";

const raw = { language: "English", type: "raw", printing: "Holofoil" };
const card: JustTcgCard = { external_ids: { tcgplayer: 42 }, variants: [
    { ...raw, condition: "Near Mint", markets: [{ price: 30, periods: { "7d": { sales_count: 2, avg: 29 }, "30d": { sales_count: 9, avg: 28, min: 20, max: 35 } } }] },
    { ...raw, condition: "Damaged", markets: [{ price: 6, periods: {} }] },
    { ...raw, condition: "Heavily Played", markets: [{ price: null }] },
    { ...raw, condition: "Near Mint", language: "Japanese", markets: [{ price: 5 }] },
    { ...raw, condition: "Near Mint", type: "graded", grading: { company: "PSA" }, markets: [{ price: 500 }] },
] };

test("the archive keeps every raw English condition, and tells no sales from an unknown count", () => {
    assert.deepEqual(archiveRows([card, { external_ids: null, variants: card.variants }]), [
        ["42", "Holofoil", "Near Mint", 30, 2, 29, 9, 28, 20, 35],
        ["42", "Holofoil", "Damaged", 6, 0, null, 0, null, null, null],
        ["42", "Holofoil", "Heavily Played", null, null, null, null, null, null, null],
    ]);
});

test("each day is its own file: a rerun replaces it, and other days stay", async () => {
    const directory = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "movers-days-")), "days");
    const archive = createMarketArchive(directory);
    assert.equal(await archive.load("2026-12-23"), null);
    const saved = await archive.save("2026-12-23", [card]);
    assert.equal(saved.rows, 3);
    assert.ok(saved.bytes > 0);
    await archive.save("2026-12-24", []);
    await archive.save("2026-12-24", [card]);
    assert.deepEqual((await fs.readdir(directory)).sort(), ["2026-12-23.json.gz", "2026-12-24.json.gz"]);
    assert.equal((await archive.load("2026-12-24"))?.rows.length, 3);
    await assert.rejects(archive.save("../latest", [card]), /YYYY-MM-DD/);
});
