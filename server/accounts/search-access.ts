import type { Request, Response } from "express";
import { parseCardSearch, SearchInputError } from "../search/card-search.ts";
import { aiSpending, STAGE_CEILINGS } from "../ai/spending.ts";
import { createBalanceStore, InvalidPlanError, NoSearchesLeftError, PlanningBusyError, type BalanceStore, type SearchOrigin } from "./balance.ts";
import { createVpnCheck } from "./vpn-check.ts";
import type { Account } from "./users.ts";
import { cookieValue, DEVICE_COOKIE } from "./cookies.ts";
import { isUnlimited } from "./unlimited.ts";

/** Room a search needs in the day's budget: its costliest stage. The closer look belongs to a photo grade, never to a search. */
const SEARCH_ROOM = Math.max(...Object.entries(STAGE_CEILINGS).map(([stage, usd]) => stage === "mint" ? 0 : usd));

interface Refusal {
    status: number;
    body: Record<string, unknown>;
    /** Server-only. The same owner already paid for exactly these normalized criteria. */
    sameSearchId?: string;
}
export interface SearchAccess {
    prepare(req: Request, res: Response, input: string): Promise<string | Refusal>;
    /** The ID the search runs under, or why it may not start. */
    begin(req: Request, res: Response, searchId: string, body: unknown, prepared: boolean, streamingFind?: boolean): Promise<Refusal | string>;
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

// Sign-in is always required in the app; tests may pass required: () => false to exercise the allowance alone.
export function createSearchAccess({ required = () => true, balance = createBalanceStore(),
    daily = aiSpending.sharedDailyBudget, vpn = createVpnCheck() }: {
    required?: () => boolean; balance?: BalanceStore; daily?: () => Promise<{ committedUsd: number; limitUsd: number }>;
    vpn?: (ip: string | null | undefined) => Promise<boolean>;
} = {}): SearchAccess {
    const accountOf = (res: Response) => res.locals.account as Account | undefined;
    // A request is admitted only while the shared budget still has room for
    // everything it may spend, so no one is charged for a search the budget
    // would then refuse to check.
    async function admit<T>(req: Request, res: Response, headroomUsd: number,
        run: (id: string, options: SearchOrigin & { unlimited: boolean; freeAllowed: boolean }) => Promise<T>): Promise<T | Refusal> {
        const account = accountOf(res);
        if (required() && !account) return { status: 401, body: { error: "Sign in to continue.", code: "SIGN_IN_REQUIRED" } };
        const id = account?.id ?? "local";
        const unlimited = !required() || isUnlimited(account?.email, undefined, account?.unlimited);
        const origin = { ip: req.ip, device: cookieValue(req, DEVICE_COOKIE) };
        try {
            // Check before either spending on interpretation or debiting a search.
            // The locked reservation is still authoritative for every provider call.
            const { committedUsd, limitUsd } = await daily();
            if (!Number.isFinite(committedUsd) || committedUsd < 0 || !Number.isFinite(limitUsd) || limitUsd < 0)
                throw new Error("Invalid AI budget");
            if (committedUsd + headroomUsd > limitUsd) return { status: 402, body: { reason: "budget",
                error: "Today's AI budget is used up. Searches resume at midnight Central." } };
            const status = unlimited ? null : await balance.status(id, origin);
            const vpnBlocked = status?.freeToday && await vpn(origin.ip);
            if (vpnBlocked && !status.paid) return { status: 402, body: { reason: "vpn", error: REFUSALS.vpn } };
            return await run(id, { ...origin, unlimited, freeAllowed: !vpnBlocked });
        } catch (error) { return refusal(error); }
    }
    return {
        prepare(req, res, input) {
            return admit(req, res, STAGE_CEILINGS.prepare, (id, options) => balance.prepare(id, input, options, options.unlimited));
        },
        async begin(req, res, searchId, body, prepared, streamingFind = false) {
            let criteria: string;
            try { criteria = JSON.stringify(parseCardSearch(body)); }
            catch (error) { return { status: 400, body: { error: error instanceof SearchInputError ? error.message : "Check your search details." } }; }
            const watch = (sameSearchId: string) => ({ ...refusal(new InvalidPlanError()), sameSearchId });
            const account = accountOf(res);
            if (prepared && streamingFind && (account || !required())) {
                // Watching an already admitted search needs no new budget headroom.
                try {
                    const existing = await balance.matchingFind(account?.id ?? "local", searchId, criteria);
                    if (existing) return watch(existing);
                } catch (error) { return refusal(error); }
            }
            return admit(req, res, SEARCH_ROOM, async (id, options) => {
                const start = await balance.startSearch(id, searchId, criteria, { ...options, prepared }, streamingFind ? "find" : "single");
                return start.existing ? watch(start.searchId) : start.searchId;
            });
        },
        async allowed(res, searchId) {
            if (!required()) return true;
            const account = accountOf(res);
            return !!account && typeof searchId === "string" && await balance.owner(searchId) === account.id;
        },
    };
}
