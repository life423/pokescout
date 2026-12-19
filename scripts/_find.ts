import "dotenv/config";
import { findCardForValue, conditionHistory } from "../server/value/service.ts";
const queries = process.argv.slice(2);
for (const q of queries) {
  const t = Date.now();
  try {
    const r = await findCardForValue(q);
    console.log(`${q} (${Date.now() - t}ms) -> "${r.input}" target=${JSON.stringify(r.target)} notes=${JSON.stringify(r.notes)}\n   ` + r.options.map(o => `${o.name} ${o.number} ${o.set} ${o.finish}${o.firstEdition ? " 1st" : ""}`).join("\n   "));
  } catch (e) { console.log(q, "ERROR", (e as Error).message); }
}
if (!queries.length) { const h = await conditionHistory("pkmnprices-12927", "holo", "NM", 90); console.log(h.length, h.slice(0, 3), h.slice(-2)); }
