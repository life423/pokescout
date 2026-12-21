import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Tests must never touch the real app, however they are started: npm test,
// the VS Code test runner or `node --test` on one file. Inside a test run
// this module runs before any folder is chosen and before any key is read.
const inTestRun = Boolean(process.env.NODE_TEST_CONTEXT) || process.execArgv.some(flag => flag === "--test" || flag.startsWith("--test="));

if (inTestRun) {
    // 1. Private storage: a throwaway folder unless the run already chose one in the temp area.
    const temp = path.resolve(os.tmpdir());
    const chosen = process.env.POKEMON_FLIPPER_DATA_DIR ? path.resolve(process.env.POKEMON_FLIPPER_DATA_DIR) : "";
    if (!chosen || path.relative(temp, chosen).startsWith("..") || path.isAbsolute(path.relative(temp, chosen)))
        process.env.POKEMON_FLIPPER_DATA_DIR = fs.mkdtempSync(path.join(temp, "pokescout-test-"));
    // 2. No real keys: every value from .env is blanked, and blank values also stop
    // dotenv from filling them in later. Tests that need a key set a fake one themselves.
    const saved: Record<string, string> = {};
    try {
        for (const line of fs.readFileSync(path.resolve(import.meta.dirname, "..", "..", ".env"), "utf8").split(/\r?\n/)) {
            const match = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
            if (match) saved[match[1]!] = match[2]!.replace(/^(["'])(.*)\1$/, "$2");
        }
    } catch { /* No .env: nothing real to hide. */ }
    for (const [key, value] of Object.entries(saved)) {
        if (key.startsWith("POKEMON_FLIPPER_")) continue; // App settings, not secrets; storage stays file-based.
        if (process.env[key] === undefined || process.env[key] === value) process.env[key] = "";
    }
    // 3. Local spending settings would change what the spending tests expect; use the defaults.
    if (saved.POKESCOUT_DAILY_AI_USD !== undefined && process.env.POKESCOUT_DAILY_AI_USD === "") process.env.POKESCOUT_DAILY_AI_USD = "30";
    // The transport tests pin a tier themselves; by default they exercise the flex path and its fallback.
    if (!process.env.POKESCOUT_AI_TIER) process.env.POKESCOUT_AI_TIER = "flex";
}
