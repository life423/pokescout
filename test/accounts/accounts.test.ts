import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import { generateKeyPairSync, sign } from "node:crypto";
import { once } from "node:events";
import fs from "node:fs/promises";
import path from "node:path";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { localApi } from "../../server/lib/local-api.ts";
import { accountRoutes, type AccountDependencies } from "../../server/accounts/routes.ts";
import { identityFromIdToken, GoogleSignInError } from "../../server/accounts/google.ts";
import { createAccountStore } from "../../server/accounts/users.ts";
import { createSessionStore } from "../../server/accounts/sessions.ts";
import { isOwner, ownerWarnings } from "../../server/accounts/owner.ts";

const settings = { clientId: "client-123.apps.googleusercontent.com", clientSecret: "secret" };
const idToken = (claims: Record<string, unknown>) => `e30.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.sig`;
const good = (nonce: string, extra: Record<string, unknown> = {}) => ({ iss: "https://accounts.google.com", aud: settings.clientId,
    exp: Math.floor(Date.now() / 1000) + 600, nonce, sub: "google-1", email: "Andrew@Example.com", email_verified: true, name: "Andrew", ...extra });

test("a Google ID token is accepted only for this app, unexpired, with the expected nonce and a verified email", () => {
    assert.deepEqual(identityFromIdToken(idToken(good("n1")), settings, "n1"), { subject: "google-1", email: "andrew@example.com", name: "Andrew" });
    for (const claims of [good("n1", { aud: "someone-else" }), good("n1", { iss: "https://evil.example" }), good("n1", { exp: 1 }),
        good("other"), good("n1", { email_verified: false }), good("n1", { sub: "" })])
        assert.throws(() => identityFromIdToken(idToken(claims), settings, "n1"), GoogleSignInError);
    assert.throws(() => identityFromIdToken("not-a-token", settings, "n1"), GoogleSignInError);
});

test("the Google profile photo is kept only when it is an https googleusercontent address", () => {
    const photo = "https://lh3.googleusercontent.com/a/abc=s96-c";
    assert.equal(identityFromIdToken(idToken(good("n1", { picture: photo })), settings, "n1").picture, photo);
    for (const picture of ["http://lh3.googleusercontent.com/a/abc", "https://evil.example/a.png", "javascript:alert(1)", 42])
        assert.equal(identityFromIdToken(idToken(good("n1", { picture })), settings, "n1").picture, undefined);
});

test("signing in again with the same Google account reuses one account", async () => {
    const accounts = createAccountStore(path.join(isolatedDataDir, "accounts-reuse.json"));
    const first = await accounts.signIn({ subject: "g-7", email: "a@example.com", name: null });
    const again = await accounts.signIn({ subject: "g-7", email: "new@example.com", name: "A" });
    assert.equal(again.id, first.id);
    assert.equal((await accounts.find(first.id))?.email, "new@example.com");
    await accounts.signIn({ subject: "g-7", email: "new@example.com", name: "A", picture: "https://lh3.googleusercontent.com/a/x" });
    assert.equal((await accounts.find(first.id))?.picture, "https://lh3.googleusercontent.com/a/x");
});

test("a fresh signed-in search survives unavailable renewal storage and still checks revocation", async t => {
    let clock = Date.now();
    const sessions = createSessionStore(path.join(isolatedDataDir, `renew-gate-${Math.random()}.json`), () => clock);
    const { call, accounts } = await serve(t, { sessions, now: () => clock });
    const account = await accounts.signIn({ subject: "google-1", email: "andrew@example.com", name: null });
    const token = await sessions.start(account.id);
    const ping = () => call("/api/ping", { cookie: "ps_session=" + token });
    const renew = sessions.renew;
    sessions.renew = async () => { throw new Error("Session writer unavailable"); };
    const fresh = await ping();
    assert.equal(fresh.status, 200);
    assert.equal(fresh.headers.has("set-cookie"), false);
    clock += 24 * 60 * 60 * 1000;
    assert.equal((await ping()).status, 503, "a due renewal must still fail closed");
    sessions.renew = renew;
    const renewed = await ping();
    assert.equal(renewed.status, 200);
    assert.match(renewed.headers.get("set-cookie") ?? "", /ps_session=/);
    await sessions.end(token);
    assert.equal((await ping()).status, 401);
});

async function serve(t: test.TestContext, overrides: Partial<AccountDependencies> = {}) {
    let owner: NodeJS.ProcessEnv = { POKESCOUT_OWNER_EMAIL: "andrew@example.com", POKESCOUT_OWNER_GOOGLE_SUB: "google-1" };
    const accountFile = path.join(isolatedDataDir, `accounts-${t.name.length}-${Math.random()}.json`);
    const deps: AccountDependencies = { settings: () => settings, owner: identity => isOwner(identity, owner),
        accounts: createAccountStore(accountFile),
        sessions: createSessionStore(path.join(isolatedDataDir, `sessions-${Math.random()}.json`)),
        exchange: async () => { throw new Error("no exchange configured"); }, keys: async () => [], now: Date.now, ...overrides };
    const accounts = accountRoutes(deps);
    const app = express();
    app.use("/api", localApi, accounts.gate, express.json());
    app.use("/api/account", accounts.api);
    app.get("/api/ping", (_req, res) => { res.json({ account: res.locals.account?.email ?? null }); });
    app.use(express.json(), accounts.callback);
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = (url: string, init: RequestInit & { cookie?: string } = {}) =>
        fetch(base + url, { ...init, redirect: "manual", headers: { "X-Pokemon-Flipper": "1", ...(init.cookie ? { cookie: init.cookie } : {}) } });
    const start = async () => {
        const response = await call("/api/account/google/start", { method: "POST" });
        assert.equal(response.status, 200);
        const url = new URL((await response.json()).authorizationUrl);
        return { url, cookie: response.headers.get("set-cookie")!.split(";")[0] };
    };
    return { call, start, base, accounts: deps.accounts, accountFile, setOwner: (value: NodeJS.ProcessEnv) => { owner = value; } };
}

test("sign-in round trip: only the starting browser finishes, the session gates the API, and sign-out ends it", async t => {
    let nonce = "";
    const { call, start, base } = await serve(t, { exchange: async (_s, code, verifier) => {
        assert.equal(code, "auth-code"); assert.ok(verifier.length >= 43);
        return idToken(good(nonce));
    } });
    assert.equal((await fetch((await call("/api/account")).url)).status, 403, "the API still requires the local app marker");
    assert.deepEqual(await (await call("/api/account")).json(), { isAdmin: false, signInRequired: true, available: true, account: null, searches: null });
    const blocked = await call("/api/ping");
    assert.equal(blocked.status, 401);
    assert.equal((await blocked.json()).code, "SIGN_IN_REQUIRED");

    const first = await start();
    assert.equal(first.url.origin + first.url.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.equal(first.url.searchParams.get("client_id"), settings.clientId);
    assert.equal(first.url.searchParams.get("code_challenge_method"), "S256");
    assert.equal(first.url.searchParams.get("scope"), "openid email profile");
    assert.match(first.cookie, /^ps_signin=/);
    const stolen = await call(`/account/google/callback?state=${first.url.searchParams.get("state")}&code=auth-code`);
    assert.equal(stolen.headers.get("location"), "/?signin=failed", "a callback without the starting browser's cookie fails");
    const replay = await call(`/account/google/callback?state=${first.url.searchParams.get("state")}&code=auth-code`, { cookie: first.cookie });
    assert.equal(replay.headers.get("location"), "/?signin=failed", "an attempt is single-use");

    const second = await start();
    nonce = second.url.searchParams.get("nonce")!;
    const done = await call(`/account/google/callback?state=${second.url.searchParams.get("state")}&code=auth-code`, { cookie: second.cookie });
    assert.equal(done.status, 303);
    assert.equal(done.headers.get("location"), "/?signin=ok");
    assert.equal(done.headers.get("cache-control"), "no-store");
    const sessionHeader = done.headers.getSetCookie().find(value => value.startsWith("ps_session="))!;
    assert.match(sessionHeader, /HttpOnly/); assert.match(sessionHeader, /SameSite=Lax/);
    const session = sessionHeader.split(";")[0];
    assert.deepEqual((await (await call("/api/account", { cookie: session })).json()).account, { email: "andrew@example.com", name: "Andrew", picture: null });
    assert.deepEqual(await (await call("/api/ping", { cookie: session })).json(), { account: "andrew@example.com" });

    await call("/api/account/sign-out", { method: "POST", cookie: session });
    assert.equal((await call("/api/ping", { cookie: session })).status, 401, "a signed-out session no longer works");

    // Top-level GET /account/google/start redirects straight to Google, refuses cross-site requests, and completes the same round trip.
    const crossSite = await fetch(base + "/account/google/start", { redirect: "manual", headers: { "Sec-Fetch-Site": "cross-site" } });
    assert.equal(crossSite.status, 403);
    const navStart = await fetch(base + "/account/google/start", { redirect: "manual", headers: { "Sec-Fetch-Site": "same-origin" } });
    assert.equal(navStart.status, 303);
    const navUrl = new URL(navStart.headers.get("location")!);
    assert.equal(navUrl.origin + navUrl.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    const navCookie = navStart.headers.get("set-cookie")!.split(";")[0];
    nonce = navUrl.searchParams.get("nonce")!;
    const navDone = await call(`/account/google/callback?state=${navUrl.searchParams.get("state")}&code=auth-code`, { cookie: navCookie });
    assert.equal(navDone.status, 303);
    assert.equal(navDone.headers.get("location"), "/?signin=ok");
});

test("declining at Google and an unconfirmed token both return without a session", async t => {
    const { call, start } = await serve(t, { exchange: async () => idToken(good("wrong-nonce")) });
    const declined = await start();
    const response = await call(`/account/google/callback?state=${declined.url.searchParams.get("state")}&error=access_denied`, { cookie: declined.cookie });
    assert.equal(response.headers.get("location"), "/?signin=declined");
    const forged = await start();
    const failed = await call(`/account/google/callback?state=${forged.url.searchParams.get("state")}&code=auth-code`, { cookie: forged.cookie });
    assert.equal(failed.headers.get("location"), "/?signin=failed");
    assert.equal(failed.headers.getSetCookie().some(value => value.startsWith("ps_session=")), false);
});

test("sign-in reports unavailable instead of starting when Google is not configured", async t => {
    const { call, base } = await serve(t, { settings: () => null });
    assert.equal((await call("/api/account/google/start", { method: "POST" })).status, 409);
    assert.equal((await (await call("/api/account")).json()).available, false);
    const navUnavailable = await fetch(base + "/account/google/start", { redirect: "manual", headers: { "Sec-Fetch-Site": "same-origin" } });
    assert.equal(navUnavailable.status, 303);
    assert.equal(navUnavailable.headers.get("location"), "/?signin=failed");
});

test("SignIn starts Google via top-level link and recovers if navigation does not unload the page", async () => {
    const source = await fs.readFile(path.join(import.meta.dirname, "../../client/src/components/account/SignIn.tsx"), "utf8");
    assert.match(source, /<a\s+href="\/account\/google\/start"/, "uses a top-level anchor navigation instead of async fetch + location.assign");
    assert.doesNotMatch(source, /location\.assign\(/, "avoids async location.assign that can stall in embedded browsers");
    assert.match(source, /pageshow/, "clears busy state on bfcache restore");
    assert.match(source, /visibilitychange/, "clears busy state when returning to the tab");
    assert.match(source, /setTimeout\(/, "recovers with an error message if the tab does not navigate away");
});

test("the Android app signs in with a Google-signed ID token from the phone's sign-in sheet, once per token", async t => {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const jwk = { ...publicKey.export({ format: "jwk" }), kid: "key-1", alg: "RS256" };
    const signed = (claims: Record<string, unknown>, key = privateKey, kid = "key-1") => {
        const head = Buffer.from(JSON.stringify({ alg: "RS256", kid, typ: "JWT" })).toString("base64url");
        const body = Buffer.from(JSON.stringify(claims)).toString("base64url");
        return `${head}.${body}.${sign("RSA-SHA256", Buffer.from(`${head}.${body}`), key).toString("base64url")}`;
    };
    const sessionFile = path.join(isolatedDataDir, `sessions-app-${Math.random()}.json`);
    const { call, base, accounts } = await serve(t, { keys: async () => [jwk], sessions: createSessionStore(sessionFile) });
    const send = (token: unknown, to = base) => fetch(`${to}/account/google/app-sign-in`, { method: "POST",
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ idToken: token }) });
    const nonce = "phone-nonce-0123456789";

    const done = await send(signed(good(nonce)));
    assert.equal(done.status, 200);
    assert.equal(done.headers.get("cache-control"), "no-store");
    const sessionHeader = done.headers.getSetCookie().find(value => value.startsWith("ps_session="))!;
    assert.match(sessionHeader, /HttpOnly/);
    assert.deepEqual(await (await call("/api/ping", { cookie: sessionHeader.split(";")[0] })).json(), { account: "andrew@example.com" });

    assert.equal((await send(signed(good(nonce)))).status, 401, "a token's nonce signs in once");
    // A restarted server (or another one on the same data) remembers it too.
    const restarted = await serve(t, { keys: async () => [jwk], sessions: createSessionStore(sessionFile) });
    assert.equal((await send(signed(good(nonce)), restarted.base)).status, 401, "the nonce is remembered across a restart");
    assert.equal((await send(signed(good("fresh-nonce-0123456789")), restarted.base)).status, 200);
    const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    for (const [token, why] of [
        [signed(good("another-nonce-0123456789"), other), "signed by someone other than Google"],
        [signed(good("third-nonce-0123456789"), privateKey, "unknown-key"), "signed with a key Google doesn't list"],
        [idToken(good("fourth-nonce-0123456789")), "unsigned"],
        [signed(good("short")), "without a real nonce"],
        [signed(good("fifth-nonce-0123456789", { aud: "someone-else" })), "for another app"],
        [signed(good("sixth-nonce-0123456789", { exp: 1 })), "expired"],
        [42, "not a token"],
    ] as const) {
        const refused = await send(token);
        assert.ok(refused.status === 400 || refused.status === 401, `a token ${why} is refused`);
        assert.equal(refused.headers.getSetCookie().some(value => value.startsWith("ps_session=")), false);
    }
    const before = (await accounts.snapshot()).accounts;
    const stranger = await send(signed(good("stranger-nonce-0123456789", { sub: "google-2", email: "someone@example.com" })));
    assert.equal(stranger.status, 403);
    assert.equal((await stranger.json()).code, "PRIVATE");
    assert.deepEqual((await accounts.snapshot()).accounts, before, "no account record is made for anyone else");
});

test("[critical:allowlist] only the owner's Google account passes: verified email and, once set, the permanent Google ID", () => {
    const env = { POKESCOUT_OWNER_EMAIL: " Andrew@Example.com ", POKESCOUT_OWNER_GOOGLE_SUB: "google-1" };
    assert.equal(isOwner({ subject: "google-1", email: "andrew@example.com" }, env), true);
    assert.equal(isOwner({ googleSubject: "google-1", email: "ANDREW@example.com" }, env), true, "stored accounts carry googleSubject");
    assert.equal(isOwner({ subject: "google-2", email: "andrew@example.com" }, env), false, "a new account reusing the email is refused");
    assert.equal(isOwner({ subject: "google-1", email: "someone@example.com" }, env), false);
    assert.equal(isOwner({ subject: "google-9", email: "andrew@example.com" }, { POKESCOUT_OWNER_EMAIL: "andrew@example.com" }), true, "email only until the ID is set");
    for (const unset of [{}, { POKESCOUT_OWNER_EMAIL: "" }, { POKESCOUT_OWNER_EMAIL: "a@x.com,b@y.com" }, { POKESCOUT_OWNER_GOOGLE_SUB: "google-1" }])
        assert.equal(isOwner({ subject: "google-1", email: "a@x.com" }, unset), false, `nobody passes with ${JSON.stringify(unset)}`);
    assert.equal(isOwner(null, env), false);
    assert.match(ownerWarnings({})[0]!, /nobody can sign in/);
    assert.match(ownerWarnings({ POKESCOUT_OWNER_EMAIL: "a@x.com" })[0]!, /POKESCOUT_OWNER_GOOGLE_SUB/);
    assert.deepEqual(ownerWarnings(env), []);
});

test("[critical:denied] any other Google account is turned away at the callback and no account record is made for it", async t => {
    let claims: Record<string, unknown> = {};
    const { call, start, accounts } = await serve(t, { exchange: async () => idToken(claims) });
    for (const stranger of [{ sub: "google-2", email: "someone@example.com" }, { sub: "google-2", email: "andrew@example.com" }]) {
        const attempt = await start();
        claims = good(attempt.url.searchParams.get("nonce")!, stranger);
        const back = await call(`/account/google/callback?state=${attempt.url.searchParams.get("state")}&code=auth-code`, { cookie: attempt.cookie });
        assert.equal(back.headers.get("location"), "/?signin=private", JSON.stringify(stranger));
        assert.equal(back.headers.getSetCookie().some(value => value.startsWith("ps_session=")), false);
    }
    assert.deepEqual((await accounts.snapshot()).accounts, {}, "no account record exists for anyone but the owner");
});

test("changing the owner in .env ends the old owner's session on the next request", async t => {
    let nonce = "";
    const { call, start, setOwner } = await serve(t, { exchange: async () => idToken(good(nonce)) });
    const attempt = await start();
    nonce = attempt.url.searchParams.get("nonce")!;
    const done = await call(`/account/google/callback?state=${attempt.url.searchParams.get("state")}&code=auth-code`, { cookie: attempt.cookie });
    const session = done.headers.getSetCookie().find(value => value.startsWith("ps_session="))!.split(";")[0];
    assert.equal((await call("/api/ping", { cookie: session })).status, 200);
    setOwner({ POKESCOUT_OWNER_EMAIL: "andrew@example.com", POKESCOUT_OWNER_GOOGLE_SUB: "google-other" });
    assert.equal((await call("/api/ping", { cookie: session })).status, 401);
    assert.equal((await (await call("/api/account", { cookie: session })).json()).account, null);
    setOwner({});
    assert.equal((await call("/api/ping", { cookie: session })).status, 401, "no owner set: nobody is signed in");
});

test("signed out, only sign-in status, start sign-in and sign-out are reachable; every other path and method is refused", async t => {
    const { call } = await serve(t);
    assert.equal((await call("/api/account")).status, 200);
    assert.equal((await call("/api/account/")).status, 200);
    assert.equal((await call("/api/account/google/start", { method: "POST" })).status, 200);
    assert.equal((await call("/api/account/sign-out", { method: "POST" })).status, 200);
    for (const [method, url] of [["GET", "/api/ping"], ["POST", "/api/account"], ["GET", "/api/account/google/start"], ["GET", "/api/account/sign-out"],
        ["DELETE", "/api/account"], ["GET", "/api/account/anything"], ["GET", "/api/ACCOUNT/../ping"], ["GET", "/api/%61ccount"], ["PUT", "/api/value/scan"], ["GET", "/api/"]]) {
        const response = await call(url, { method });
        assert.equal(response.status, 401, `${method} ${url}`);
    }
});

test("a session lasts 30 days from its last use: using the app renews it at most once a day", async () => {
    let clock = 1_000_000;
    const sessions = createSessionStore(path.join(isolatedDataDir, `sessions-renew-${Math.random()}.json`), () => clock);
    const token = await sessions.start("owner");
    assert.equal(await sessions.renew(token), false, "a fresh session needs no renewal");
    clock += 20 * 86_400_000;
    assert.equal(await sessions.renew(token), true);
    assert.equal(await sessions.renew(token), false, "once a day at most");
    clock += 29 * 86_400_000;
    assert.ok(await sessions.session(token), "still signed in 49 days after sign-in, because it was used on day 20");
    clock += 2 * 86_400_000;
    assert.equal(await sessions.session(token), null, "30 days unused ends it");
    assert.equal(await sessions.renew(token), false, "an expired session cannot be revived");
});
