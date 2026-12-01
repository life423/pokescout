// Read-only: shows what Pokescout's AI calls cost, from the app's own spending ledger.
// Run once before a search ("snapshot"), then again after it to see that search's cost.
//   node scripts/ai-spend.mjs
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const env = Object.fromEntries((await fs.readFile(path.join(root, ".env"), "utf8").catch(() => "")).split(/\r?\n/)
    .map(line => /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line)).filter(Boolean).map(([, key, value]) => [key, value.trim().replace(/^["']|["']$/g, "")]));
const dataDir = path.resolve(process.env.POKEMON_FLIPPER_DATA_DIR ?? env.POKEMON_FLIPPER_DATA_DIR ?? path.join(root, "data"));
const book = JSON.parse(await fs.readFile(path.join(dataDir, "ai-spending-v2.json"), "utf8").catch(() => '{"searches":{}}'));
const now = Object.fromEntries(Object.entries(book.searches ?? {}).map(([id, account]) => [id, { spent: account.spentUsd ?? 0, held: account.heldUsd ?? 0, calls: account.attempts ?? 0 }]));
const snapshotFile = path.join(os.tmpdir(), "pokescout-ai-spend-snapshot.json");
const before = JSON.parse(await fs.readFile(snapshotFile, "utf8").catch(() => "null"));
const usd = value => `$${value.toFixed(4)}`;
const total = Object.values(now).reduce((sum, row) => sum + row.spent, 0);
console.log(`All recorded AI spending: ${usd(total)} across ${Object.keys(now).length} searches`);
const top = Object.entries(now).sort(([, a], [, b]) => b.spent - a.spent).slice(0, 8);
if (top.length) console.log("Most expensive searches (a full search reviews many listings):");
for (const [id, row] of top) console.log(`  ${id}: ${usd(row.spent)} for ${row.calls} AI calls (${usd(row.calls ? row.spent / row.calls : 0)} per call)`);
if (before) {
    const changed = Object.entries(now).map(([id, row]) => ({ id, spent: row.spent - (before[id]?.spent ?? 0), calls: row.calls - (before[id]?.calls ?? 0), held: row.held }))
        .filter(row => row.spent > 0 || row.calls > 0);
    console.log(changed.length ? "Since the last run:" : "No new AI spending since the last run.");
    for (const row of changed) console.log(`  search ${row.id}: ${usd(row.spent)} for ${row.calls} AI calls${row.held > 0 ? ` (${usd(row.held)} still in progress)` : ""}`);
    if (changed.length > 1) console.log(`  together: ${usd(changed.reduce((sum, row) => sum + row.spent, 0))}`);
}
await fs.writeFile(snapshotFile, JSON.stringify(now));
console.log("Snapshot saved. Run this again after the search to see what it cost.");
