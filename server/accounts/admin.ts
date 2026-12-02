import { Router, type RequestHandler } from "express";
import path from "node:path";
import { aiSpending } from "../ai/spending.ts";
import { jsonStore } from "../lib/json-store.ts";
import { DATA_DIR } from "../lib/paths.ts";
import { centralDay, type BalanceStore } from "./balance.ts";
import type { AccountStore } from "./users.ts";

type Receipt = Awaited<ReturnType<BalanceStore["adjustPaid"]>>;
type Audit = Record<string, Receipt>;
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function adminRoutes(balance: BalanceStore, accounts: AccountStore,
    spending = (id: string) => aiSpending.summary(id),
    auditFile = path.join(DATA_DIR, "accounts", "admin-log.json")) {
    const router = Router();
    const log = jsonStore<Audit>(auditFile, () => ({}),
        (value): value is Audit => !!value && typeof value === "object" && !Array.isArray(value));

    function adjust(sign: number): RequestHandler {
        return async (req, res) => {
            const id = String(req.params.id), operation = req.get("Idempotency-Key");
            if (!operation || !uuid.test(operation) || !req.body || Object.keys(req.body).length !== 1 ||
                !Number.isInteger(req.body.searches) || req.body.searches < 1 || req.body.searches > 500) {
                res.status(400).json({ error: "Supply a UUID Idempotency-Key and 1 to 500 searches." }); return;
            }
            if (!uuid.test(id) || !await accounts.find(id)) { res.status(404).json({ error: "Account not found." }); return; }
            try {
                const receipt = await balance.adjustPaid(operation, res.locals.account.id, id, sign * req.body.searches);
                await log.change(entries => { entries[operation] = receipt; });
                res.json({ paid: receipt.paid });
            } catch (error) {
                if (error instanceof Error && error.message === "Adjustment ID already used") {
                    res.status(409).json({ error: error.message }); return;
                }
                res.status(503).json({ error: "Retry the adjustment with the same Idempotency-Key." });
            }
        };
    }
    router.post("/accounts/:id/grant", adjust(1));
    router.post("/accounts/:id/revoke", adjust(-1));
    router.get("/log", async (_req, res) => {
        // The balance receipts also cover an interrupted audit-log write.
        const { adjustments = {} } = await balance.snapshot();
        res.json(Object.entries(adjustments).sort(([, a], [, b]) => b.at - a.at).slice(0, 200)
            .map(([operationId, entry]) => ({ operationId, ...entry, action: entry.delta > 0 ? "grant" : "revoke" })));
    });
    router.get("/summary", async (_req, res) => {
        const day = centralDay(Date.now()), { searches } = await balance.snapshot();
        const settledUsd = { free: 0, paid: 0, unlimited: 0, repeat: 0 };
        let freeHeldUsd = 0, refundsToday = 0, legacyRefundsForSearchesStartedToday = 0;
        let freeSearches = 0, paidSearches = 0;
        for (const [id, charge] of Object.entries(searches)) {
            if (charge.refundedAt !== undefined && centralDay(charge.refundedAt) === day) refundsToday++;
            if (charge.day !== day) continue;
            if (charge.refunded && charge.refundedAt === undefined) legacyRefundsForSearchesStartedToday++;
            if (charge.kind === "free") freeSearches++;
            if (charge.kind === "paid") paidSearches++;
            const cost = await spending(id);
            settledUsd[charge.kind] += cost.settledUsd;
            if (charge.kind === "free") freeHeldUsd += cost.heldUsd;
        }
        res.json({ searchStartDay: day, freeSearches, paidSearches, refundsToday, legacyRefundsForSearchesStartedToday,
            settledUsd, freeHeldUsd, freeLimitUsd: Number(process.env.POKESCOUT_FREE_DAILY_USD ?? 25) });
    });
    return router;
}
