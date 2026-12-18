import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import path from "node:path";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { localApi } from "../../server/lib/local-api.ts";
import { accountRoutes, type AccountDependencies } from "../../server/accounts/routes.ts";
import { identityFromIdToken, GoogleSignInError } from "../../server/accounts/google.ts";
import { createAccountStore } from "../../server/accounts/users.ts";
import { createSessionStore } from "../../server/accounts/sessions.ts";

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

async function serve(t: test.TestContext, overrides: Partial<AccountDependencies> = {}) {
    let required = true;
    const deps: AccountDependencies = { settings: () => settings, required: () => required,
        accounts: createAccountStore(path.join(isolatedDataDir, `accounts-${t.name.length}-${Math.random()}.json`)),
        sessions: createSessionStore(path.join(isolatedDataDir, `sessions-${Math.random()}.json`)),
        exchange: async () => { throw new Error("no exchange configured"); }, now: Date.now, ...overrides };
    const accounts = accountRoutes(deps);
    const app = express();
    app.use("/api", localApi, express.json());
    app.use("/api/account", accounts.api);
    app.use("/api", accounts.requireSignIn);
    app.get("/api/ping", (_req, res) => { res.json({ account: res.locals.account?.email ?? null }); });
    app.use(accounts.callback);
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const call = (url: string, init: RequestInit & { cookie?: string; agent?: string } = {}) =>
        fetch(base + url, { ...init, redirect: "manual", headers: { "X-Pokemon-Flipper": "1", ...(init.cookie ? { cookie: init.cookie } : {}),
            ...(init.agent ? { "User-Agent": init.agent } : {}) } });
    const start = async (agent?: string) => {
        const response = await call("/api/account/google/start", { method: "POST", agent });
        assert.equal(response.status, 200);
        const url = new URL((await response.json()).authorizationUrl);
        return { url, cookie: response.headers.get("set-cookie")!.split(";")[0] };
    };
    return { call, start, setRequired: (value: boolean) => { required = value; } };
}

test("sign-in round trip: only the starting browser finishes, the session gates the API, and sign-out ends it", async t => {
    let nonce = "";
    const { call, start, setRequired } = await serve(t, { exchange: async (_s, code, verifier) => {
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
    setRequired(false);
    assert.equal((await call("/api/ping")).status, 200, "with the flag off the app works as before");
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
    const { call } = await serve(t, { settings: () => null });
    assert.equal((await call("/api/account/google/start", { method: "POST" })).status, 409);
    assert.equal((await (await call("/api/account")).json()).available, false);
});

test("the Android app signs in through the phone's browser and only its own WebView redeems the hand-back", async t => {
    let nonce = "";
    const { call, start } = await serve(t, { exchange: async () => idToken(good(nonce)) });
    const app = "Mozilla/5.0 (Linux; Android 15; wv) Chrome/140 Mobile PokescoutApp/1";
    const attempt = await start(app);
    nonce = attempt.url.searchParams.get("nonce")!;
    // The browser that finishes at Google never had the WebView's attempt cookie.
    const back = await call(`/account/google/callback?state=${attempt.url.searchParams.get("state")}&code=auth-code`);
    assert.equal(back.status, 200);
    assert.equal(back.headers.getSetCookie().some(value => value.startsWith("ps_session=")), false, "the phone's browser gets no session");
    const link = new URL((await back.text()).match(/href="(pokescout:[^"]+)"/)![1].replace(/&amp;/g, "&"));
    assert.equal(link.searchParams.get("outcome"), "ok");
    assert.match(link.searchParams.get("origin")!, /^http:\/\/127\.0\.0\.1:\d+$/);
    const code = link.searchParams.get("code")!;
    assert.ok(code.length >= 40);

    const stranger = await call(`/account/google/app-finish?code=${code}`);
    assert.equal(stranger.headers.get("location"), "/?signin=failed", "a hand-back without the WebView's attempt cookie fails");
    assert.equal((await call(`/account/google/app-finish?code=${code}`, { cookie: attempt.cookie })).headers.get("location"), "/?signin=failed",
        "a hand-back is single-use, even after a failed try");

    const again = await start(app);
    nonce = again.url.searchParams.get("nonce")!;
    const html = await (await call(`/account/google/callback?state=${again.url.searchParams.get("state")}&code=auth-code`)).text();
    const second = new URL(html.match(/href="(pokescout:[^"]+)"/)![1].replace(/&amp;/g, "&")).searchParams.get("code")!;
    const done = await call(`/account/google/app-finish?code=${second}`, { cookie: again.cookie });
    assert.equal(done.headers.get("location"), "/?signin=ok");
    const session = done.headers.getSetCookie().find(value => value.startsWith("ps_session="))!.split(";")[0];
    assert.deepEqual(await (await call("/api/ping", { cookie: session })).json(), { account: "andrew@example.com" });

    const declined = await start(app);
    const cancel = await (await call(`/account/google/callback?state=${declined.url.searchParams.get("state")}&error=access_denied`)).text();
    assert.match(cancel, /outcome=declined/);
    assert.doesNotMatch(cancel, /code=/);
});
