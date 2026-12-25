import { randomBytes } from "node:crypto";
import { Router, type Request, type RequestHandler, type Response } from "express";
import { authorizationUrl, exchangeCode, googleKeys, googleSettings, identityFromIdToken, newAttempt, verifiedAppIdentity, type GoogleKey, type GoogleSettings } from "./google.ts";
import { createAccountStore, type AccountStore } from "./users.ts";
import { createSessionStore, renewalDue, SESSION_LIFETIME_MS, type SessionStore } from "./sessions.ts";
import type { BalanceStore } from "./balance.ts";
import { cookieValue, DEVICE_COOKIE } from "./cookies.ts";
import { isAdmin, isUnlimited } from "./unlimited.ts";
import { flipsEnabled } from "../flips/enabled.ts";
import { isOwner } from "./owner.ts";

const callbackPath = "/account/google/callback";
/** The Android app posts the ID token from Google's sign-in sheet here. Hosted, it sits behind the Azure sign-in gate like the rest. */
export const appSignInPath = "/account/google/app-sign-in";
const sessionCookie = "ps_session", attemptCookie = "ps_signin";
const ATTEMPT_MS = 10 * 60_000;

export interface AccountDependencies {
    settings: () => GoogleSettings | null;
    /** Only the owner's Google account may sign in (owner.ts). */
    owner: (identity: { subject?: string | null; googleSubject?: string | null; email?: string | null }) => boolean;
    accounts: AccountStore;
    sessions: SessionStore;
    exchange: (settings: GoogleSettings, code: string, verifier: string, redirectUri: string) => Promise<string>;
    /** Google's ID token signing keys, for the Android app's sign-in. */
    keys: () => Promise<GoogleKey[]>;
    now: () => number;
    balance?: Pick<BalanceStore, "status">;
}

export function defaultAccountDependencies(): AccountDependencies {
    return { settings: () => googleSettings(), owner: identity => isOwner(identity),
        accounts: createAccountStore(), sessions: createSessionStore(), exchange: (s, c, v, r) => exchangeCode(s, c, v, r), keys: () => googleKeys(), now: Date.now };
}

/** The only /api endpoints a signed-out browser may call: read sign-in status, start sign-in, sign out. */
const OPEN_ENDPOINTS = new Set(["GET /account", "HEAD /account", "POST /account/google/start", "POST /account/sign-out"]);
// Lax, not Strict: the session cookie is set on Google's redirect back, which some browsers (Safari) drop for Strict.
// Cross-site requests are already refused by localApi (custom header, same origin, Sec-Fetch-Site), so Strict adds nothing.
// Secure follows https: on localhost there is no network to protect it from, and Safari refuses Secure cookies over http://localhost.
const sessionCookieOptions = (req: Request) => ({ path: "/", sameSite: "lax" as const, httpOnly: true, secure: req.secure });

function privateResponse(res: Response) { res.set({ "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" }); }
const redirectUri = (req: Request) => process.env.GOOGLE_REDIRECT_URI?.trim() || `${req.protocol}://${req.get("host")}${callbackPath}`;

export function accountRoutes(deps: AccountDependencies = defaultAccountDependencies()) {
    const api = Router(), callback = Router();
    const attempts = new Map<string, { browser: string; nonce: string; verifier: string; redirectUri: string; expires: number }>();

    /** Starts a Google sign-in for this browser and returns Google's address for it. */
    function beginAttempt(req: Request, res: Response, settings: GoogleSettings): string {
        for (const [state, attempt] of attempts) if (attempt.expires <= deps.now()) attempts.delete(state);
        const attempt = newAttempt(), browser = randomBytes(32).toString("hex"), uri = redirectUri(req);
        attempts.set(attempt.state, { browser, nonce: attempt.nonce, verifier: attempt.verifier, redirectUri: uri, expires: deps.now() + ATTEMPT_MS });
        // The attempt belongs to the browser that started it.
        res.cookie(attemptCookie, browser, { path: callbackPath, sameSite: "lax", httpOnly: true, secure: req.secure, maxAge: ATTEMPT_MS });
        return authorizationUrl(settings, attempt, uri);
    }

    async function signedIn(req: Request, renewResponse?: Response) {
        const token = cookieValue(req, sessionCookie);
        const session = token ? await deps.sessions.session(token) : null;
        const account = session ? await deps.accounts.find(session.accountId) : null;
        // The owner check runs on every request, so changing the owner in .env ends any other session at once.
        if (!token || !session || account?.status !== "active" || (session.version ?? 0) !== (account.sessionVersion ?? 0) || !deps.owner(account)) return null;
        // The fresh read still checks revocation on every request. Only take
        // the shared write lease when due, then recheck inside the lease.
        if (renewResponse && renewalDue(session.expiresAt, deps.now()) && await deps.sessions.renew(token))
            renewResponse.cookie(sessionCookie, token, { ...sessionCookieOptions(req), maxAge: SESSION_LIFETIME_MS });
        return account;
    }

    /** Every /api route sits behind this: the owner's session, or 401. */
    const requireSignIn: RequestHandler = async (req, res, next) => {
        try {
            const account = await signedIn(req, res);
            if (!account) { res.status(401).json({ error: "Sign in to continue.", code: "SIGN_IN_REQUIRED" }); return; }
            res.locals.account = account;
            next();
        } catch { res.status(503).json({ error: "Your account could not be checked. Try again in a moment." }); }
    };

    /** Mounted on /api ahead of every router and body parser: default deny, with OPEN_ENDPOINTS let through. */
    const gate: RequestHandler = (req, res, next) => {
        const route = `${req.method} ${req.path.replace(/\/+$/, "") || "/"}`;
        if (OPEN_ENDPOINTS.has(route)) { next(); return; }
        void requireSignIn(req, res, next);
    };

    const requireAdmin: RequestHandler = async (req, res, next) => {
        privateResponse(res);
        const account = await signedIn(req);
        if (!account) { res.status(401).json({ error: "Sign in to continue.", code: "SIGN_IN_REQUIRED" }); return; }
        if (!isAdmin(account.email)) { res.status(403).json({ error: "Administrator access required.", code: "ADMIN_ONLY" }); return; }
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
        const admin = !!account && isAdmin(account.email);
        res.json({ isAdmin: admin, ...(admin && flipsEnabled() && { flips: true }), signInRequired: true, available: deps.settings() !== null,
            account: account && { email: account.email, name: account.name, picture: account.picture ?? null },
            searches: account && deps.balance ? { ...await deps.balance.status(account.id, { ip: req.ip, device }), unlimited: isUnlimited(account.email, undefined, account.unlimited) } : null });
    });
    api.post("/google/start", (req, res) => {
        const settings = deps.settings();
        if (!settings) { res.status(409).json({ error: "Sign-in is temporarily unavailable." }); return; }
        res.json({ authorizationUrl: beginAttempt(req, res, settings) });
    });
    api.post("/sign-out", async (req, res) => {
        const token = cookieValue(req, sessionCookie);
        if (token) await deps.sessions.end(token);
        res.clearCookie(sessionCookie, sessionCookieOptions(req));
        res.json({ signInRequired: true, available: deps.settings() !== null, account: null, searches: null });
    });

    // Top-level navigation start: a direct link click avoids losing the user gesture across an async fetch
    // and matches hosted 302/303 sign-in redirects inside embedded browsers.
    callback.get("/account/google/start", (req, res) => {
        privateResponse(res);
        if (req.get("sec-fetch-site") === "cross-site") { res.status(403).type("text").send("Start sign-in from Pokescout."); return; }
        const settings = deps.settings();
        if (!settings) { res.redirect(303, "/?signin=failed"); return; }
        res.redirect(303, beginAttempt(req, res, settings));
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
                    const idToken = await deps.exchange(settings, code, attempt.verifier, attempt.redirectUri);
                    const identity = identityFromIdToken(idToken, settings, attempt.nonce, deps.now());
                    // Anyone but the owner is turned away before an account record is ever made for them.
                    const account = deps.owner(identity) ? await deps.accounts.signIn(identity) : null;
                    if (!account) outcome = "private";
                    else if (account.status === "active") {
                        const token = await deps.sessions.start(account.id, account.sessionVersion);
                        res.cookie(sessionCookie, token, { ...sessionCookieOptions(req), maxAge: SESSION_LIFETIME_MS });
                        outcome = "ok";
                    }
                } catch { /* Only a generic outcome travels back to the page. */ }
            }
        }
        res.redirect(303, `/?signin=${outcome}`);
    });

    // Google refuses its web sign-in inside an app, so the Android app uses Google's own sign-in sheet on the phone
    // and sends the ID token here (MainActivity), after the same token got it past the Azure sign-in gate.
    callback.post(appSignInPath, async (req, res) => {
        privateResponse(res);
        const settings = deps.settings();
        const idToken = (req.body as { idToken?: unknown } | undefined)?.idToken;
        if (!settings) { res.status(409).json({ error: "Sign-in is temporarily unavailable." }); return; }
        if (typeof idToken !== "string" || idToken.length > 8192) { res.status(400).json({ error: "Sign-in didn't finish." }); return; }
        try {
            const { identity, nonce, expires } = await verifiedAppIdentity(idToken, settings, deps.keys, deps.now());
            if (!await deps.sessions.claimNonce(nonce, expires)) { res.status(401).json({ error: "Sign-in didn't finish." }); return; }
            const account = deps.owner(identity) ? await deps.accounts.signIn(identity) : null;
            if (!account) { res.status(403).json({ error: "Pokescout is private. That Google account can't sign in.", code: "PRIVATE" }); return; }
            if (account.status !== "active") { res.status(403).json({ error: "This account can't sign in." }); return; }
            const token = await deps.sessions.start(account.id, account.sessionVersion);
            res.cookie(sessionCookie, token, { ...sessionCookieOptions(req), maxAge: SESSION_LIFETIME_MS });
            res.json({ ok: true });
        } catch { res.status(401).json({ error: "Sign-in didn't finish." }); }
    });
    return { api, callback, gate, requireSignIn, requireAdmin };
}
