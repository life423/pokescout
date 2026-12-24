import sql from "mssql";
import { dbSettings } from "./config.ts";
import { getPool } from "./pool.ts";
import { startDatabase } from "./index.ts";
import { digest, sellerKey, type Observation } from "./observations.ts";

type Details = { id: string; seller: { username: string | null } | null; title: string };
type Question = { prompt: string; instructions: string; schema: unknown; schemaName: string };
type Row = Record<string, unknown>;
type Read = (keys: string[]) => Promise<Map<string, Row>>;
export function assessmentKey(request: Question, hashes: string[], model: string) {
    const { prompt, instructions, schemaName, schema } = request;
    const body = JSON.parse(prompt);
    body.itemSpecifics = Object.fromEntries(Object.entries(body.itemSpecifics ?? {}).sort(([a], [b]) => a.localeCompare(b)));
    return digest(JSON.stringify([1, model, schemaName, schema, instructions, body, hashes]));
}

// Only server-validated model output is eligible. Never store request bodies,
// listings, identifiers from the seller, buyer notes, destination or images.
export function assessmentRow(key: string, details: Details, answer: unknown): Observation | undefined {
    const seller = sellerKey(details.seller);
    if (!seller || !answer || typeof answer !== "object") return;
    const data = answer as Row;
    if (!data.identityReading || !data.conditionAssessment || !Array.isArray(data.identityConcerns) ||
        Object.keys(data).length !== 3) return;
    const text = JSON.stringify(data).toLowerCase();
    if (text.length > 48000 || /https?:|data:image|[\w.-]+@[\w.-]+\./.test(text) ||
        [details.title, details.seller?.username].some(s => s && text.includes(s.toLowerCase()))) return;
    return { table: "shared_assessments", key, seller, item: details.id, data };
}

async function readBatch(keys: string[]): Promise<Map<string, Row>> {
    const settings = dbSettings();
    if (!settings || !await startDatabase()) return new Map();
    const rows = await (await getPool(settings)).request().input("keys", sql.NVarChar(sql.MAX), JSON.stringify(keys))
        .query(`SELECT row_key,payload FROM dbo.shared_assessments WHERE row_key IN
            (SELECT CONVERT(char(64),value) FROM OPENJSON(@keys))`);
    return new Map(rows.recordset.map(row => [row.row_key, JSON.parse(row.payload)]));
}

let pending: { key: string; resolve: (answer?: Row) => void }[] = [];
let running = false;
// Giving up means paying for a new check that takes seconds and may grade the same photos differently, so a slow answer
// is worth waiting for. A healthy database answers well inside this.
const WAIT_MS = 1500;
let missed = 0, lastLogged = -Infinity;
function gaveUp() {
    missed++;
    if (performance.now() - lastLogged < 60_000) return;
    console.log(`Saved photo checks: ${missed} not looked up within ${WAIT_MS} ms, so a new check may be paid for.`);
    missed = 0; lastLogged = performance.now();
}
async function drain() {
    if (running) return;
    running = true;
    try {
        while (pending.length) {
            const batch = pending.splice(0, 100);
            const rows = await readBatch(batch.map(b => b.key)).catch(error => { console.log("Saved photo checks could not be read:", error instanceof Error ? error.name : "unknown error"); return null; });
            for (const b of batch) b.resolve(rows?.get(b.key));
        }
    } finally { running = false; }
}
export async function sharedAssessment(key: string, details: Details, read?: Read): Promise<Row | undefined> {
    try {
        if (!sellerKey(details.seller)) return;
        if (read) return (await read([key])).get(key);
        if (!dbSettings() || pending.length >= 100) return;
        return await new Promise<Row | undefined>(resolve => {
            const timer = setTimeout(() => { gaveUp(); resolve(undefined); }, WAIT_MS);
            pending.push({ key, resolve: answer => { clearTimeout(timer); resolve(answer); } });
            if (pending.length === 1 && !running) setTimeout(() => void drain(), 5);
        });
    } catch { return undefined; }
}
