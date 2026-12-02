import { Router, type RequestHandler } from "express";
import path from "node:path";
import { aiSpending } from "../ai/spending.ts";
import { jsonStore } from "../lib/json-store.ts";
import { DATA_DIR } from "../lib/paths.ts";
import { centralDay, usesFreeBudget, type BalanceStore } from "./balance.ts";
import { isUnlimited } from "./unlimited.ts";
import type { SessionStore } from "./sessions.ts";
import type { AccountStore, FlagEvent } from "./users.ts";

type Receipt = Awaited<ReturnType<BalanceStore["adjustPaid"]>>;
type Audit = Record<string, Receipt | FlagEvent>;
function describeCriteria(raw: string): string {
    try {
        const c = JSON.parse(raw);
        return [c.name, c.set, c.number && `#${c.number}`, c.year, c.finish, c.grader, c.grade].filter(Boolean).join(" Â· ") || raw;
    } catch { return raw; }
}
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;

export function adminRoutes(balance: BalanceStore, accounts: AccountStore, sessions: SessionStore,
    spending: (id: string) => Promise<{ settledUsd: number; heldUsd: number }> = (id: string) => aiSpending.summary(id),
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
    router.get("/accounts", async (req, res) => {
        const { query = "" } = req.query;
        if (typeof query !== "string" || Object.keys(req.query).some(key => key !== "query")) {
            res.status(400).json({ error: "Supply one email filter." }); return;
        }
        const [book, ledger] = await Promise.all([accounts.snapshot(), balance.snapshot()]);
        const now = Date.now(), day = centralDay(now);
        const counts = new Map<string, number>();
        for (const search of Object.values(ledger.searches)) if (search.at >= now - 7 * 86400000)
            counts.set(search.accountId, (counts.get(search.accountId) ?? 0) + 1);
        res.json(Object.values(book.accounts).filter(a => a.email.toLowerCase().includes(query.trim().toLowerCase()))
            .sort((a, b) => b.lastSignInAt.localeCompare(a.lastSignInAt))
            .map(({ id, email, name, status, lastSignInAt, createdAt, unlimited }) => ({
                id, email, name, status, lastSignInAt, createdAt, unlimited: isUnlimited(email, undefined, unlimited),
                environmentUnlimited: isUnlimited(email), self: id === res.locals.account.id,
                paid: ledger.accounts[id]?.paid ?? 0, freeUsed: ledger.accounts[id]?.freeDay === day, recentCount: counts.get(id) ?? 0
            })));
    });
    router.get("/accounts/:id/searches", async (req, res) => {
        const { id } = req.params;
        if (!uuid.test(id) || !await accounts.find(id)) { res.status(404).json({ error: "Account not found." }); return; }
        const recent = Object.entries((await balance.snapshot()).searches).filter(([, s]) => s.accountId === id)
            .sort(([, a], [, b]) => b.at - a.at).slice(0, 50);
        res.json(await Promise.all(recent.map(async ([searchId, { kind, day, refunded, criteria }]) => ({
            searchId, kind, day, refunded, criteria: describeCriteria(criteria), providerUsd: (await spending(searchId)).settledUsd
        }))));
    });
    function flag(field: "blocked" | "unlimited"): RequestHandler {
        return async (req, res) => {
            const value = req.body?.[field], id = String(req.params.id);
            if (typeof value !== "boolean" || Object.keys(req.body).length !== 1) {
                res.status(400).json({ error: "Supply a single boolean setting." }); return;
            }
            const target = uuid.test(id) && await accounts.find(id);
            if (!target) { res.status(404).json({ error: "Account not found." }); return; }
            if (field === "unlimited" && !value && isUnlimited(target.email)) {
                res.status(409).json({ error: "Unlimited access is set by the environment." }); return;
            }
            if (field === "blocked" && value && res.locals.account.id === id) {
                res.status(409).json({ error: "You cannot block your own account." }); return;
            }
            const change = await accounts.setFlag(res.locals.account.id, id, field, value);
            if (field === "blocked" && value) await sessions.endAllFor(id);
            await log.change(entries => { entries[change.id] = change.event; });
            res.json({ [field]: value });
        };
    }
    router.post("/accounts/:id/block", flag("blocked"));
    router.post("/accounts/:id/unlimited", flag("unlimited"));
    router.get("/log", async (_req, res) => {
        // The balance receipts also cover an interrupted audit-log write.
        const { adjustments = {} } = await balance.snapshot();
        const { events = {} } = await accounts.snapshot();
        const entries = { ...await log.read(), ...adjustments, ...events };
        res.json(Object.entries(entries).sort(([, a], [, b]) => b.at - a.at).slice(0, 200)
            .map(([operationId, entry]) => "delta" in entry ? { operationId, ...entry, details: entry.delta,
                action: entry.delta > 0 ? "grant" : "revoke" } : { operationId, ...entry }));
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
            if (usesFreeBudget(charge.kind)) freeHeldUsd += cost.heldUsd;
        }
        const all = Object.values((await accounts.snapshot()).accounts);
        res.json({ sharedDailyBudget: await aiSpending.sharedDailyBudget(), totalAccounts: all.length, newAccounts: all.filter(a => centralDay(Date.parse(a.createdAt)) === day).length, searchStartDay: day, freeSearches, paidSearches, refundsToday, legacyRefundsForSearchesStartedToday,
            settledUsd, freeHeldUsd, freeLimitUsd: Number(process.env.POKESCOUT_FREE_DAILY_USD ?? 25) });
    });
    return router;
}
