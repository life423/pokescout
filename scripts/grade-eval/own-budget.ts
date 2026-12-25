// Gives a scoring run its own prepaid budget, apart from the $30 a day the app's searches and grades share.
// Only the scoring scripts load it, before they start; nothing in the app imports it. Set TEST_BUDGET_FILE
// to a JSON file outside the repo, then:
//   node --import tsx --import ./scripts/grade-eval/own-budget.ts scripts/grade-eval.ts ...
// The total never starts over: once $30 has been set aside across all runs and days, no more calls are sent.
// A test with its own approval can use its own file and a lower total: TEST_BUDGET_TOTAL_USD, never above $30.
import "dotenv/config";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { aiSpending, createAiSpendingGuard } from "../../server/ai/spending.ts";
import { withFileLease } from "../../server/lib/file-lease.ts";
import { DATA_DIR } from "../../server/lib/paths.ts";

const UNITS = 1e9, SHARE = UNITS / 4, LIMIT_USD = Number(process.env.TEST_BUDGET_TOTAL_USD ?? 30);
if (!(LIMIT_USD > 0 && LIMIT_USD <= 30)) throw new Error("TEST_BUDGET_TOTAL_USD must be above 0 and at most 30.");
const TOTAL = Math.round(LIMIT_USD * UNITS);

/** The same promise the shared budget makes, kept in one file: `allocated` counts everything spent or set aside so far. */
export function ownBudget(file: string) {
    const read = (): number => {
        try {
            const { allocated } = JSON.parse(readFileSync(file, "utf8")) as { allocated: unknown };
            if (!Number.isSafeInteger(allocated) || (allocated as number) < 0) throw new Error("The test budget file is damaged, so no paid request can be sent.");
            return allocated as number;
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return 0;
            throw error;
        }
    };
    const change = <T>(run: (used: number) => { next?: number; value: T }) => withFileLease(file, async () => {
        const { next, value } = run(read());
        if (next !== undefined) writeFileSync(file, JSON.stringify({ allocated: next, usd: next / UNITS }));
        return value;
    }, { timeoutError: () => new Error("The test budget is busy.") });
    return {
        allocate: (_day: string, need: number) => change(used => {
            const granted = need > 0 && need <= TOTAL - used ? Math.min(Math.max(need, SHARE), TOTAL - used) : 0;
            return { next: granted ? used + granted : undefined, value: { allocated: used + granted, granted } };
        }),
        release: (_day: string, amount: number) => change(used => ({ next: amount > 0 && amount <= used ? used - amount : undefined, value: undefined })),
    };
}

const file = process.env.TEST_BUDGET_FILE;
if (file) {
    const directory = path.dirname(path.resolve(file));
    mkdirSync(directory, { recursive: true });
    // The app's own pause switch still stops these runs.
    const control = JSON.parse(readFileSync(path.join(DATA_DIR, "ai-spending.json"), "utf8")) as { paused: boolean };
    if (control.paused !== false) throw new Error("Paid AI is paused, so no scoring run can start.");
    writeFileSync(path.join(directory, "ai-spending.json"), JSON.stringify({ paused: false, perSearchCapUsd: null }));
    const budget = ownBudget(path.resolve(file));
    Object.assign(aiSpending, createAiSpendingGuard({ directory, ...budget }));
    console.log(`Using the test budget: $${((await budget.allocate("", 0)).allocated / UNITS).toFixed(2)} of $${LIMIT_USD} used so far.`);
}
