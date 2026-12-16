import type { Request, Response } from "express";
import { parseCardSearch, SearchInputError } from "../search/card-search.ts";
import { aiSpending } from "../ai/spending.ts";
import { createBalanceStore, InvalidPlanError, NoSearchesLeftError, PlanningBusyError, type BalanceStore, type SearchOrigin } from "./balance.ts";
import { spendingExempt } from "./provider-budget.ts";
import { createVpnCheck } from "./vpn-check.ts";
import type { Account } from "./users.ts";
import { cookieValue, DEVICE_COOKIE } from "./cookies.ts";
import { isUnlimited } from "./unlimited.ts";

interface Refusal { status: number; body: Record<string, unknown> }
export interface SearchAccess {
    prepare(req: Request, res: Response, input: string): Promise<string | Refusal>;
    begin(req: Request, res: Response, searchId: string, body: unknown, prepared: boolean): Promise<Refusal | null>;
    refund(searchId: string): Promise<void>;
    allowed(res: Response, searchId: unknown): Promise<boolean>;
}

const MIDNIGHT = "Your next free search is ready at midnight Central.";
const REFUSALS = {
    used: `You've used today's free search. ${MIDNIGHT}`,
    shared: `Today's free search has already been used on this device or network. ${MIDNIGHT}`,
    vpn: "Free searches aren't available over a VPN or proxy. Turn it off to use today's free search.",
};

function refusal(error: unknown): Refusal {
    if (error instanceof PlanningBusyError)
        return { status: 429, body: { error: "Too many search requests. Please wait a minute and try again." } };
    if (error instanceof InvalidPlanError)
        return { status: 409, body: { error: "This search has already started or expired. Submit your search again." } };
    if (error instanceof NoSearchesLeftError) {
        const reason = error.reason === "paused" ? "vpn" : error.reason;
        return { status: 402, body: { error: REFUSALS[reason], code: "NO_SEARCHES_LEFT", reason, nextFreeAt: new Date(error.nextFreeAt).toISOString() } };
    }
    return { status: 503, body: { error: "Your search allowance could not be checked. Try again shortly.", reason: "unavailable" } };
}

export function createSearchAccess({ required = () => process.env.POKESCOUT_REQUIRE_SIGN_IN === "1", balance = createBalanceStore(),
    daily = aiSpending.sharedDailyBudget, vpn = createVpnCheck() }: {
    required?: () => boolean; balance?: BalanceStore; daily?: () => Promise<{ committedUsd: number; limitUsd: number }>;
    vpn?: (ip: string | null | undefined) => Promise<boolean>;
} = {}): SearchAccess {
    const accountOf = (res: Response) => res.locals.account as Account | undefined;
    async function admit<T>(req: Request, res: Response,
        run: (id: string, options: SearchOrigin & { unlimited: boolean; freeAllowed: boolean }) => Promise<T>): Promise<T | Refusal> {
        const account = accountOf(res);
        if (required() && !account) return { status: 401, body: { error: "Sign in to continue.", code: "SIGN_IN_REQUIRED" } };
        const id = account?.id ?? "local";
        const unlimited = !required() || isUnlimited(account?.email, undefined, account?.unlimited);
        const origin = { ip: req.ip, device: cookieValue(req, DEVICE_COOKIE) };
        try {
            // Check before either spending on interpretation or debiting a search.
            // The locked reservation is still authoritative for every provider call.
            if (!spendingExempt()) {
                const { committedUsd, limitUsd } = await daily();
                if (!Number.isFinite(committedUsd) || committedUsd < 0 || !Number.isFinite(limitUsd) || limitUsd < 0)
                    throw new Error("Invalid AI budget");
                if (committedUsd >= limitUsd) return { status: 402, body: { reason: "budget",
                    error: "Today's AI budget is used up. Searches resume at midnight Central." } };
            }
            const status = unlimited ? null : await balance.status(id, origin);
            const vpnBlocked = status?.freeToday && await vpn(origin.ip);
            if (vpnBlocked && !status.paid) return { status: 402, body: { reason: "vpn", error: REFUSALS.vpn } };
            return await run(id, { ...origin, unlimited, freeAllowed: !vpnBlocked });
        } catch (error) { return refusal(error); }
    }
    return {
        prepare(req, res, input) {
            return admit(req, res, (id, options) => balance.prepare(id, input, options, options.unlimited));
        },
        async begin(req, res, searchId, body, prepared) {
            let criteria: string;
            try { criteria = JSON.stringify(parseCardSearch(body)); }
            catch (error) { return { status: 400, body: { error: error instanceof SearchInputError ? error.message : "Check your search details." } }; }
            return admit(req, res, async (id, options) => {
                await balance.charge(id, searchId, criteria, { ...options, prepared });
                return null;
            });
        },
        async refund(searchId) { await balance.refund(searchId); },
        async allowed(res, searchId) {
            if (!required()) return true;
            const account = accountOf(res);
            return !!account && typeof searchId === "string" && await balance.owner(searchId) === account.id;
        },
    };
}
