import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";

// Every suite receives private storage, including older tests that do not
// import an isolation fixture. Provider mocks must not touch real ledgers.
// Only these tagged behavior checks gate a deploy. Verify actual passes so a
// renamed, deleted or skipped test cannot silently turn its gate green.
const critical = process.argv.includes("--critical");
const gates = ["sharedholds", "sharedcaps", "lease", "auth", "session", "allowlist", "denied", "ebay", "recovery", "verification", "credits", "openai", "crease", "photoCrease", "structural", "creaseTitle", "mint", "ink", "peel", "damage", "disclosure", "packing", "rawDisclosure",
    "auction-ai", "auction-ebay", "auction-credits", "auction-notes", "auction-stop", "auction-catalog", "auction-wording", "find-reattach", "find-photo-recovery"];
const args = critical ? ["--test-reporter=tap", "--test-timeout=30000", "--test-name-pattern=^\\[critical:",
    "test/ai/ledger-burst.test.ts", "test/lib/spending-lease.test.ts", "test/app.test.ts", "test/accounts/accounts.test.ts", "test/accounts/balance.test.ts", "test/ebay/search-budget.test.ts",
    "test/pricing/research-budget.test.ts", "test/search/interpret.test.ts", "test/search/raw-live-regressions.test.ts",
    "test/search/deal-evaluation.test.ts", "test/search/listing-condition.test.ts", "test/search/raw-recovery.test.ts", "test/auctions/safety.test.ts"] : [...process.argv.slice(2), "test/**/*.test.*"];
const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pokemon-test-suite-"));
try {
    // Each test file starts a TypeScript worker and several suites spawn more
    // processes. Unbounded CPU-count concurrency can starve their local servers
    // and turn request deadlines into spurious failures on busy machines.
    const child = spawn(process.execPath, ["--import", "tsx", "--test", "--test-concurrency=4", ...args], {
        stdio: critical ? ["ignore", "pipe", "inherit"] : "inherit",
        env: { ...process.env, TMPDIR: directory, TEMP: directory, TMP: directory, POKEMON_FLIPPER_DATA_DIR: directory, POKEMON_FLIPPER_STORAGE: "file", POKEMON_FLIPPER_SQL_TEST: "0" },
    });
    let report = "";
    child.stdout?.setEncoding("utf8").on("data", chunk => { report += chunk; process.stdout.write(chunk); });
    const stop = () => child.kill("SIGTERM");
    process.once("SIGINT", stop); process.once("SIGTERM", stop);
    process.exitCode = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code, signal) => resolve(code ?? (signal ? 1 : 0)));
    });
    if (critical) {
        const passes = new Set([...report.matchAll(/^ok \d+ - \[critical:([\w-]+)\].*$/gm)]
            .filter(match => !/# (SKIP|TODO)/i.test(match[0])).map(match => match[1]));
        for (const gate of gates) if (!passes.has(gate)) {
            console.error("Missing passing critical check:", gate);
            process.exitCode = 1;
        }
    }
    process.removeListener("SIGINT", stop); process.removeListener("SIGTERM", stop);
} finally { await fs.rm(directory, { recursive: true, force: true }); }
