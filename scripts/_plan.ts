import "dotenv/config";
import { createSearchPlanner } from "../server/search/plan.ts";
const plan = createSearchPlanner({ photoEditions: async c => c });
for (const q of process.argv.slice(2)) { try { const p = await plan({ input: q }); console.log(q, JSON.stringify(p.criteria), p.catalogStatus, p.truncated, p.choices.map(c => `${c.name}|${c.number}|${c.set}`)); } catch (e) { console.log(q, "ERR", (e as Error).message); } }
