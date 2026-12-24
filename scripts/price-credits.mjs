// Read-only: what this computer's PKMNPrices credits were spent on, by feature, from the app's own records.
//   npm run price-credits            since the last daily reset (midnight UTC)
//   npm run price-credits -- 48      the last 48 hours
// The hosted app writes the same facts as "price-credits" log lines. A script that calls PKMNPrices itself leaves no record:
// use pkmnPricesGet (server/pricing/pkmnprices.ts) inside withProviderContext({ searchId: randomUUID(), creditCap }), which
// saves the script's name with every charge and stops it at its cap.
import "dotenv/config";
import fs from "node:fs/promises";
import path from "node:path";

const hours = Number(process.argv[2]);
const since = hours > 0 ? Date.now() - hours * 3_600_000 : Math.floor(Date.now() / 86_400_000) * 86_400_000;
const folder = path.join(path.resolve(process.env.POKEMON_FLIPPER_DATA_DIR ?? path.join(import.meta.dirname, "..", "data")), "price-research-budgets");
const files = (await fs.readdir(folder, { recursive: true }).catch(() => [])).filter(name => name.endsWith(".json")).map(name => path.join(folder, name));
const totals = new Map();
let unreadable = 0, unreported = 0;
for (const file of files) {
    if ((await fs.stat(file)).mtimeMs < since) continue;
    let attempts;
    try { ({ attempts } = JSON.parse(await fs.readFile(file, "utf8"))); if (!Array.isArray(attempts)) throw new Error(); }
    catch { unreadable++; continue; }
    const seen = new Set();
    for (const attempt of attempts) {
        if (Date.parse(attempt.reservedAt) < since) continue;
        const name = `${attempt.feature ?? "not recorded"}${attempt.script ? ` (script ${attempt.script})` : ""}`;
        const row = totals.get(name) ?? { credits: 0, requests: 0, lookups: 0 }, credits = attempt.headers?.["x-credits-charged"];
        if (credits === undefined) unreported++;
        row.credits += credits ?? 0; row.requests++;
        if (!seen.has(name)) { seen.add(name); row.lookups++; }
        totals.set(name, row);
    }
}
const rows = [...totals].sort(([, a], [, b]) => b.credits - a.credits);
console.log(`PKMNPrices credits recorded here since ${new Date(since).toISOString()}: ${rows.reduce((sum, [, row]) => sum + row.credits, 0)}`);
for (const [name, row] of rows) console.log(`  ${name}: ${row.credits} credits, ${row.lookups} lookups, ${row.requests} requests`);
if (unreported) console.log(`${unreported} requests have no reported charge (failed, unfinished or not billed).`);
if (unreadable) console.log(`${unreadable} records couldn't be read.`);
