// Import first. Makes the answer-key scorer provably $0 before any server module loads:
// - development replay in pipeline mode refuses every eBay API call and judges each saved
//   quote at the moment eBay gave it;
// - provider keys are blanked (blank, not deleted, so a later dotenv load cannot refill them);
// - every network request through fetch fails hard and is counted;
// - all server storage goes to a throwaway folder, never the real data or cache.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export const OFFLINE_DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "pokescout-answer-key-"));
process.env.NODE_ENV = "development";
process.env.POKESCOUT_REPLAY = "pipeline";
delete process.env.POKESCOUT_REPLAY_AI;
process.env.POKESCOUT_RECORD_SEARCHES = "off";
process.env.POKEMON_FLIPPER_DATA_DIR = OFFLINE_DATA_DIR;
process.env.POKEMON_FLIPPER_STORAGE = "file";
for (const name of ["OPENAI_API_KEY", "EBAY_CLIENT_ID", "EBAY_CLIENT_SECRET", "EBAY_SANDBOX_CLIENT_ID", "EBAY_SANDBOX_CLIENT_SECRET",
    "PKMNPRICES_API_KEY", "JUSTTCG_API_KEY", "POKEPRICE_API_KEY", "AZURE_SQL_SERVER", "POKESCOUT_SQL_SERVER"]) process.env[name] = "";

export class NetworkBlockedError extends Error {
    constructor(target: string) { super(`The offline answer-key scorer blocked a network request to ${target}.`); this.name = "NetworkBlockedError"; }
}
export const blockedRequests: string[] = [];
globalThis.fetch = (async (input: string | URL | Request) => {
    const target = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
    blockedRequests.push(new URL(target).host);
    throw new NetworkBlockedError(new URL(target).host);
}) as typeof fetch;

export function removeOfflineData() {
    fs.rmSync(OFFLINE_DATA_DIR, { recursive: true, force: true });
}
