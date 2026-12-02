import { randomBytes } from "node:crypto";
import { Router, type Request, type RequestHandler, type Response } from "express";
import { authorizationUrl, exchangeCode, googleSettings, identityFromIdToken, newAttempt, type GoogleSettings } from "./google.ts";
import { createAccountStore, type AccountStore } from "./users.ts";
import { createSessionStore, SESSION_LIFETIME_MS, type SessionStore } from "./sessions.ts";
import type { BalanceStore } from "./balance.ts";
import { cookieValue, DEVICE_COOKIE } from "./cookies.ts";
import { isUnlimited } from "./unlimited.ts";

const callbackPath = "/account/google/callback";
const sessionCookie = "ps_session", attemptCookie = "ps_signin";
const ATTEMPT_MS = 10 * 60_000;

export interface AccountDependencies {
    settings: () => GoogleSettings | null;
    required: () => boolean;
    accounts: AccountStore;
    sessions: SessionStore;
    exchange: (settings: GoogleSettings, code: string, verifier: string, redirectUri: string) => Promise<string>;
    now: () => number;
    balance?: Pick<BalanceStore, "status">;
}

export function defaultAccountDependencies(): AccountDependencies {
    return { settings: () => googleSettings(), required: () => process.env.POKESCOUT_REQUIRE_SIGN_IN === "1",
        accounts: createAccountStore(), sessions: createSessionStore(), exchange: (s, c, v, r) => exchangeCode(s, c, v, r), now: Date.now };
}

function privateResponse(res: Response) { res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }); }
const redirectUri = (req: Request) => process.env.GOOGLE_REDIRECT_URI?.trim() || `${req.protocol}://${req.get("host")}${callbackPath}`;

export function accountRoutes(deps: AccountDependencies = defaultAccountDependencies()) {
    const api = Router(), callback = Router();
    const attempts = new Map<string, { browser: string; nonce: string; verifier: string; redirectUri: string; expires: number }>();

    async function signedIn(req: Request) {
        const token = cookieValue(req, sessionCookie);
        const session = token ? await deps.sessions.session(token) : null;
        const account = session ? await deps.accounts.find(session.accountId) : null;
        return account?.status === "active" && (session?.version ?? 0) === (account.sessionVersion ?? 0) ? account : null;
    }

    /** Every other /api route sits behind this once sign-in is required. */
    const requireSignIn: RequestHandler = async (req, res, next) => {
        if (!deps.required()) { next(); return; }
        try {
            const account = await signedIn(req);
            if (!account) { res.status(401).json({ error: "Sign in to continue.", code: "SIGN_IN_REQUIRED" }); return; }
            res.locals.account = account;
            next();
        } catch { res.status(503).json({ error: "Your account could not be checked. Try again in a moment." }); }
    };

    const adminEmail = (email: string) => (process.env.POKESCOUT_ADMIN_EMAILS ?? "").split(",")
        .some(value => value.trim().toLowerCase() === email.toLowerCase());
    const requireAdmin: RequestHandler = async (req, res, next) => {
        privateResponse(res);
        const account = await signedIn(req);
        if (!account) { res.status(401).json({ error: "Sign in to continue.", code: "SIGN_IN_REQUIRED" }); return; }
        if (!adminEmail(account.email)) { res.status(403).json({ error: "Administrator access required.", code: "ADMIN_ONLY" }); return; }
        res.locals.account = account;
        next();
    };

    api.use((_req, res, next) => { privateResponse(res); next(); });
    api.get("/", async (req, res) => {
        // Every browser gets a lasting random id, so one browser has one free search a day however many accounts sign in.
        let device = cookieValue(req, DEVICE_COOKIE);
        if (!device || !/^[a-f0-9]{64}$/.test(device)) {
            device = randomBytes(32).toString("hex");
            res.cookie(DEVICE_COOKIE, device, { path: "/", sameSite: "lax", httpOnly: true, secure: req.secure, maxAge: 400 * 24 * 60 * 60_000 });
        }
        const account = await signedIn(req);
        res.json({ isAdmin: !!account && adminEmail(account.email), signInRequired: deps.required(), available: deps.settings() !== null,
            account: account && { email: account.email, name: account.name },
            searches: account && deps.balance ? { ...await deps.balance.status(account.id, { ip: req.ip, device }), unlimited: isUnlimited(account.email, undefined, account.unlimited) } : null });
    });
    api.post("/google/start", (req, res) => {
        const settings = deps.settings();
        if (!settings) { res.status(409).json({ error: "Sign-in is temporarily unavailable." }); return; }
        for (const [state, attempt] of attempts) if (attempt.expires <= deps.now()) attempts.delete(state);
        const attempt = newAttempt(), browser = randomBytes(32).toString("hex"), uri = redirectUri(req);
        attempts.set(attempt.state, { browser, nonce: attempt.nonce, verifier: attempt.verifier, redirectUri: uri, expires: deps.now() + ATTEMPT_MS });
        // The attempt belongs to the browser that started it from the protected API.
        res.cookie(attemptCookie, browser, { path: callbackPath, sameSite: "lax", httpOnly: true, secure: req.secure, maxAge: ATTEMPT_MS });
        res.json({ authorizationUrl: authorizationUrl(settings, attempt, uri) });
    });
    api.post("/sign-out", async (req, res) => {
        const token = cookieValue(req, sessionCookie);
        if (token) await deps.sessions.end(token);
        res.clearCookie(sessionCookie, { path: "/", sameSite: "lax", httpOnly: true, secure: req.secure });
        res.json({ signInRequired: deps.required(), available: deps.settings() !== null, account: null, searches: null });
    });

    // Google returns by top-level navigation, so this sits outside /api.
    callback.get(callbackPath, async (req, res) => {
        privateResponse(res);
        const { state, code, error } = req.query;
        const attempt = typeof state === "string" ? attempts.get(state) : undefined;
        if (typeof state === "string") attempts.delete(state);
        res.clearCookie(attemptCookie, { path: callbackPath, sameSite: "lax", httpOnly: true, secure: req.secure });
        const settings = deps.settings();
        let outcome = "failed";
        if (attempt && settings && attempt.expires > deps.now() && cookieValue(req, attemptCookie) === attempt.browser) {
            if (error === "access_denied") outcome = "declined";
            else if (typeof code === "string" && code.length > 0 && code.length <= 4096 && error === undefined) {
                try {
                    const identity = identityFromIdToken(await deps.exchange(settings, code, attempt.verifier, attempt.redirectUri), settings, attempt.nonce, deps.now());
                    const account = await deps.accounts.signIn(identity);
                    if (account.status === "active") {
                        const token = await deps.sessions.start(account.id, account.sessionVersion);
                        res.cookie(sessionCookie, token, { path: "/", sameSite: "lax", httpOnly: true, secure: req.secure, maxAge: SESSION_LIFETIME_MS });
                        outcome = "ok";
                    }
                } catch { /* Only a generic outcome travels back to the page. */ }
            }
        }
        res.redirect(303, `/?signin=${outcome}`);
    });
    return { api, callback, requireSignIn, requireAdmin };
}
