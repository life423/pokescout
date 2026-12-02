import type { Request, Response } from "express";
import { parseCardSearch } from "../search/card-search.ts";
import { aiSpending } from "../ai/spending.ts";
import { createBalanceStore, NoSearchesLeftError, type BalanceStore } from "./balance.ts";
import { createVpnCheck } from "./vpn-check.ts";
import type { Account } from "./users.ts";
import { cookieValue, DEVICE_COOKIE } from "./cookies.ts";
import { isUnlimited } from "./unlimited.ts";

/** How the search routes charge, refund and check ownership. Without sign-in, everything is allowed. */
export interface SearchAccess {
    /** null to go ahead, or the refusal to send. */
    begin(req: Request, res: Response, searchId: string, body: unknown): Promise<{ status: number; body: Record<string, unknown> } | null>;
    refund(searchId: string): Promise<void>;
    allowed(res: Response, searchId: unknown): Promise<boolean>;
}

const MIDNIGHT = "Your next free search is ready at midnight Central.";
const REFUSALS = {
    used: `You've used today's free search. ${MIDNIGHT}`,
    shared: `Today's free search has already been used on this device or network. ${MIDNIGHT}`,
    budget: `Free searches are taking a short break for today. ${MIDNIGHT}`,
    unavailable: "Free-search spending could not be checked. Try again shortly.",
    vpn: "Free searches aren't available over a VPN or proxy. Turn it off to use today's free search.",
};

export function createSearchAccess({ required = () => process.env.POKESCOUT_REQUIRE_SIGN_IN === "1", balance = createBalanceStore(),
    freeDailyUsd = () => Number(process.env.POKESCOUT_FREE_DAILY_USD ?? 25), spentUsd = async (searchId: string) => (await aiSpending.summary(searchId)).committedUsd,
    vpn = createVpnCheck() }: {
    required?: () => boolean; balance?: BalanceStore; freeDailyUsd?: () => number; spentUsd?: (searchId: string) => Promise<number>;
    vpn?: (ip: string | null | undefined) => Promise<boolean>;
} = {}): SearchAccess {
    const accountOf = (res: Response) => res.locals.account as Account | undefined;
    return {
        async begin(req, res, searchId, body) {
            if (!required()) return null;
            // The network and browser asking; the signed-in account is on the response.
            const ip = req.ip, device = cookieValue(req, DEVICE_COOKIE);
            const account = accountOf(res);
            if (!account) return { status: 401, body: { error: "Sign in to continue.", code: "SIGN_IN_REQUIRED" } };
            let criteria: string;
            // An invalid request is refused by the search itself, without a charge.
            try { criteria = JSON.stringify(parseCardSearch(body)); } catch { return null; }
            if (isUnlimited(account.email, undefined, account.unlimited)) { await balance.charge(account.id, searchId, criteria, { unlimited: true }); return null; }
            // Safety nets, checked only when a free search is on the table.
            let blocked: "budget" | "vpn" | "unavailable" | null = null;
            if ((await balance.status(account.id, { ip, device })).freeToday) {
                try {
                    const ids = await balance.freeSearchesToday();
                    const costs = await Promise.all(ids.map(id => spentUsd(id)));
                    const limit = freeDailyUsd();
                    if (!Number.isFinite(limit) || limit < 0 || costs.some(cost => !Number.isFinite(cost) || cost < 0))
                        blocked = "unavailable";
                    else if (costs.reduce((sum, cost) => sum + cost, 0) >= limit) blocked = "budget";
                } catch { blocked = "unavailable"; }
                if (!blocked && await vpn(ip)) blocked = "vpn";
            }
            try { await balance.charge(account.id, searchId, criteria, { freeAllowed: blocked === null, ip, device }); return null; }
            catch (error) {
                if (!(error instanceof NoSearchesLeftError)) throw error;
                const reason = error.reason === "paused" ? blocked ?? "budget" : error.reason;
                return { status: reason === "unavailable" ? 503 : 402, body: { error: REFUSALS[reason], code: "NO_SEARCHES_LEFT", reason, nextFreeAt: new Date(error.nextFreeAt).toISOString() } };
            }
        },
        async refund(searchId) { if (required()) await balance.refund(searchId); },
        async allowed(res, searchId) {
            if (!required()) return true;
            const account = accountOf(res);
            return !!account && typeof searchId === "string" && await balance.owner(searchId) === account.id;
        },
    };
}
