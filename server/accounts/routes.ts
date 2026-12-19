import { randomBytes } from "node:crypto";
import { Router, type Request, type RequestHandler, type Response } from "express";
import { authorizationUrl, exchangeCode, googleSettings, identityFromIdToken, newAttempt, type GoogleSettings } from "./google.ts";
import { createAccountStore, type AccountStore } from "./users.ts";
import { createSessionStore, SESSION_LIFETIME_MS, type SessionStore } from "./sessions.ts";
import type { BalanceStore } from "./balance.ts";
import { cookieValue, DEVICE_COOKIE } from "./cookies.ts";
import { isAdmin, isUnlimited } from "./unlimited.ts";
import { isOwner } from "./owner.ts";

const callbackPath = "/account/google/callback", appFinishPath = "/account/google/app-finish", appCookiePath = "/account/google";
/** The app's WebView opens this to sign in. Hosted, the Azure sign-in gate lets it, the callback and appFinishPath through. */
export const appStartPath = "/account/google/app-start";
/** The phone's browser passes through here on its way back to the app. The gate is NOT told to let it through. */
export const appHandbackPath = "/account/google/app-handback";
/** The Azure sign-in gate's session cookie (Easy Auth). */
export const GATE_COOKIE = "AppServiceAuthSession";
/** How long the gate's session lasts (Easy Auth's default cookie expiration, 8 hours). */
const GATE_SESSION_MS = 8 * 60 * 60_000;
const sessionCookie = "ps_session", attemptCookie = "ps_signin";
const ATTEMPT_MS = 10 * 60_000, HANDOFF_MS = 2 * 60_000;
/** The Android app's WebView adds this to its user agent (mobile/capacitor.config.ts). */
const APP_USER_AGENT = /\bPokescoutApp\/\d/;
export const APP_SCHEME = "pokescout";
const fromApp = (req: Request) => APP_USER_AGENT.test(req.get("user-agent") ?? "");

export interface AccountDependencies {
    settings: () => GoogleSettings | null;
    /** Only the owner's Google account may sign in (owner.ts). */
    owner: (identity: { subject?: string | null; googleSubject?: string | null; email?: string | null }) => boolean;
    accounts: AccountStore;
    sessions: SessionStore;
    exchange: (settings: GoogleSettings, code: string, verifier: string, redirectUri: string) => Promise<string>;
    now: () => number;
    balance?: Pick<BalanceStore, "status">;
}

export function defaultAccountDependencies(): AccountDependencies {
    return { settings: () => googleSettings(), owner: identity => isOwner(identity),
        accounts: createAccountStore(), sessions: createSessionStore(), exchange: (s, c, v, r) => exchangeCode(s, c, v, r), now: Date.now };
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
    const attempts = new Map<string, { browser: string; nonce: string; verifier: string; redirectUri: string; expires: number; app: boolean }>();
    // Google refuses sign-in inside an app's WebView, so the app opens it in the phone's browser. The
    // browser comes back with a one-time code that only the WebView holding the attempt cookie can redeem.
    // Hosted, the Azure sign-in gate in front of the app has its own session, which only the browser can get (Google
    // refuses the WebView). The browser goes back through appHandbackPath, which the gate guards, so it arrives
    // with the gate's session cookie; the handoff carries that cookie to the WebView, and both locks let the app in.
    const handoffs = new Map<string, { browser: string; accountId: string; gateSession?: string; expires: number }>();

    /** Starts a Google sign-in for this browser and returns Google's address for it. */
    function beginAttempt(req: Request, res: Response, settings: GoogleSettings, app: boolean): string {
        for (const [state, attempt] of attempts) if (attempt.expires <= deps.now()) attempts.delete(state);
        for (const [code, handoff] of handoffs) if (handoff.expires <= deps.now()) handoffs.delete(code);
        const attempt = newAttempt(), browser = randomBytes(32).toString("hex"), uri = redirectUri(req);
        attempts.set(attempt.state, { browser, nonce: attempt.nonce, verifier: attempt.verifier, redirectUri: uri, expires: deps.now() + ATTEMPT_MS, app });
        // The attempt belongs to the browser that started it.
        res.cookie(attemptCookie, browser, { path: app ? appCookiePath : callbackPath, sameSite: "lax", httpOnly: true, secure: req.secure, maxAge: ATTEMPT_MS });
        return authorizationUrl(settings, attempt, uri);
    }

    async function signedIn(req: Request) {
        const token = cookieValue(req, sessionCookie);
        const session = token ? await deps.sessions.session(token) : null;
        const account = session ? await deps.accounts.find(session.accountId) : null;
        // The owner check runs on every request, so changing the owner in .env ends any other session at once.
        return account?.status === "active" && (session?.version ?? 0) === (account.sessionVersion ?? 0) && deps.owner(account) ? account : null;
    }

    /** Every /api route sits behind this: the owner's session, or 401. */
    const requireSignIn: RequestHandler = async (req, res, next) => {
        try {
            const account = await signedIn(req);
            if (!account) { res.status(401).json({ error: "Sign in to continue.", code: "SIGN_IN_REQUIRED" }); return; }
            res.locals.account = account;
            // Using the app keeps it signed in: the session and its cookie roll forward once a day.
            const token = cookieValue(req, sessionCookie)!;
            if (await deps.sessions.renew(token)) res.cookie(sessionCookie, token, { ...sessionCookieOptions(req), maxAge: SESSION_LIFETIME_MS });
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
        res.json({ isAdmin: !!account && isAdmin(account.email), signInRequired: true, available: deps.settings() !== null,
            account: account && { email: account.email, name: account.name, picture: account.picture ?? null },
            searches: account && deps.balance ? { ...await deps.balance.status(account.id, { ip: req.ip, device }), unlimited: isUnlimited(account.email, undefined, account.unlimited) } : null });
    });
    api.post("/google/start", (req, res) => {
        const settings = deps.settings();
        if (!settings) { res.status(409).json({ error: "Sign-in is temporarily unavailable." }); return; }
        res.json({ authorizationUrl: beginAttempt(req, res, settings, fromApp(req)) });
    });
    api.post("/sign-out", async (req, res) => {
        const token = cookieValue(req, sessionCookie);
        if (token) await deps.sessions.end(token);
        res.clearCookie(sessionCookie, sessionCookieOptions(req));
        res.json({ signInRequired: true, available: deps.settings() !== null, account: null, searches: null });
    });

    // Google returns by top-level navigation, so this sits outside /api.
    callback.get(callbackPath, async (req, res) => {
        privateResponse(res);
        const { state, code, error } = req.query;
        const attempt = typeof state === "string" ? attempts.get(state) : undefined;
        if (typeof state === "string") attempts.delete(state);
        res.clearCookie(attemptCookie, { path: callbackPath, sameSite: "lax", httpOnly: true, secure: req.secure });
        const settings = deps.settings();
        let outcome = "failed", handoff: string | null = null;
        // An app attempt finishes in the phone's browser, which never held the attempt cookie; the handoff checks it instead.
        if (attempt && settings && attempt.expires > deps.now() && (attempt.app || cookieValue(req, attemptCookie) === attempt.browser)) {
            if (error === "access_denied") outcome = "declined";
            else if (typeof code === "string" && code.length > 0 && code.length <= 4096 && error === undefined) {
                try {
                    const idToken = await deps.exchange(settings, code, attempt.verifier, attempt.redirectUri);
                    const identity = identityFromIdToken(idToken, settings, attempt.nonce, deps.now());
                    // Anyone but the owner is turned away before an account record is ever made for them.
                    const account = deps.owner(identity) ? await deps.accounts.signIn(identity) : null;
                    if (!account) outcome = "private";
                    else if (account.status === "active" && attempt.app) {
                        handoff = randomBytes(32).toString("base64url");
                        handoffs.set(handoff, { browser: attempt.browser, accountId: account.id, expires: deps.now() + HANDOFF_MS });
                        outcome = "ok";
                    } else if (account.status === "active") {
                        const token = await deps.sessions.start(account.id, account.sessionVersion);
                        res.cookie(sessionCookie, token, { ...sessionCookieOptions(req), maxAge: SESSION_LIFETIME_MS });
                        outcome = "ok";
                    }
                } catch { /* Only a generic outcome travels back to the page. */ }
            }
        }
        if (attempt?.app && handoff) { res.redirect(303, `${appHandbackPath}?${new URLSearchParams({ code: handoff })}`); return; }
        if (attempt?.app) { returnToApp(req, res, outcome, null); return; }
        res.redirect(303, `/?signin=${outcome}`);
    });

    // The app's WebView opens this when it isn't signed in (MainActivity); Google then opens in the phone's browser.
    callback.get(appStartPath, (req, res) => {
        privateResponse(res);
        const settings = deps.settings();
        if (!settings) { appPage(res, "Sign-in is temporarily unavailable."); return; }
        res.redirect(302, beginAttempt(req, res, settings, true));
    });
    // Behind the gate: a browser without the gate's session signs in to it first, then lands here with its cookie.
    // Locally there is no gate and no cookie, and the hand-back goes on without one.
    callback.get(appHandbackPath, (req, res) => {
        privateResponse(res);
        const { code } = req.query;
        const handoff = typeof code === "string" ? handoffs.get(code) : undefined;
        if (!handoff || handoff.expires <= deps.now() || handoff.gateSession !== undefined) { returnToApp(req, res, "failed", null); return; }
        const gateSession = cookieValue(req, GATE_COOKIE);
        handoff.gateSession = gateSession && gateSession.length <= 8192 ? gateSession : "";
        returnToApp(req, res, "ok", code as string);
    });

    // The app's WebView opens this from the browser's hand-back link, carrying its attempt cookie.
    callback.get(appFinishPath, async (req, res) => {
        privateResponse(res);
        const { code, outcome } = req.query;
        const handoff = typeof code === "string" ? handoffs.get(code) : undefined;
        if (typeof code === "string") handoffs.delete(code);
        const browser = cookieValue(req, attemptCookie);
        res.clearCookie(attemptCookie, { path: appCookiePath, sameSite: "lax", httpOnly: true, secure: req.secure });
        let result = outcome === "declined" || outcome === "private" ? outcome : "failed";
        if (handoff && handoff.expires > deps.now() && browser === handoff.browser) {
            try {
                const account = await deps.accounts.find(handoff.accountId);
                if (account?.status === "active" && deps.owner(account)) {
                    const token = await deps.sessions.start(account.id, account.sessionVersion);
                    res.cookie(sessionCookie, token, { ...sessionCookieOptions(req), maxAge: SESSION_LIFETIME_MS });
                    // The gate's cookie as the gate itself sets it, but lasting: the WebView drops session cookies when it closes.
                    if (handoff.gateSession) res.cookie(GATE_COOKIE, handoff.gateSession, { path: "/", sameSite: "none", httpOnly: true, secure: true, maxAge: GATE_SESSION_MS });
                    result = "ok";
                }
            } catch { /* Only a generic outcome travels back to the page. */ }
        }
        if (result === "ok") { res.redirect(303, "/?signin=ok"); return; }
        appPage(res, result === "declined" ? "Sign-in was cancelled." : result === "private"
            ? "Pokescout is private. That Google account can't sign in." : "Sign-in didn't finish.");
    });
    return { api, callback, gate, requireSignIn, requireAdmin };
}

/** Hands the browser back to the app, which opens appFinishPath on this server in its WebView. */
function returnToApp(req: Request, res: Response, outcome: string, code: string | null) {
    const link = `${APP_SCHEME}://signin?${new URLSearchParams({ origin: `${req.protocol}://${req.get("host")}`, outcome, ...(code && { code }) })}`;
    const href = link.replace(/&/g, "&amp;").replace(/"/g, "&quot;");
    const message = outcome === "ok" ? "You're signed in." : outcome === "declined" ? "Sign-in was cancelled."
        : outcome === "private" ? "Pokescout is private. That Google account can't sign in." : "Sign-in didn't finish.";
    res.status(200).type("html").send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta http-equiv="refresh" content="0;url=${href}">
<title>Back to Pokescout</title><style>body{font:16px system-ui,sans-serif;background:#0d0b14;color:#f2eefa;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center}
a{display:inline-block;margin-top:16px;padding:12px 20px;border-radius:999px;background:#f2eefa;color:#0d0b14;text-decoration:none;font-weight:600}</style></head>
<body><main><p>${message}</p><a href="${href}">Return to Pokescout</a></main></body></html>`);
}

const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** A sign-in result inside the app, with a button to try again (it never goes back to the gate, which would loop). */
function appPage(res: Response, message: string) {
    res.status(200).type("html").send(`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Pokescout</title>
<style>body{font:16px system-ui,sans-serif;background:#0d0b14;color:#f2eefa;display:grid;place-items:center;min-height:100vh;margin:0;text-align:center;padding:24px}
a{display:inline-block;margin-top:16px;padding:12px 20px;border-radius:999px;background:#f2eefa;color:#0d0b14;text-decoration:none;font-weight:600}</style></head>
<body><main><p>${escapeHtml(message)}</p><a href="${appStartPath}">Sign in with Google</a></main></body></html>`);
}
