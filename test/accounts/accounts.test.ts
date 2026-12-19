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

async function serve(t: test.TestContext, overrides: Partial<AccountDependencies> = {}) {
    let owner: NodeJS.ProcessEnv = { POKESCOUT_OWNER_EMAIL: "andrew@example.com", POKESCOUT_OWNER_GOOGLE_SUB: "google-1" };
    const accountFile = path.join(isolatedDataDir, `accounts-${t.name.length}-${Math.random()}.json`);
    const deps: AccountDependencies = { settings: () => settings, owner: identity => isOwner(identity, owner),
        accounts: createAccountStore(accountFile),
        sessions: createSessionStore(path.join(isolatedDataDir, `sessions-${Math.random()}.json`)),
        exchange: async () => { throw new Error("no exchange configured"); }, now: Date.now, ...overrides };
    const accounts = accountRoutes(deps);
    const app = express();
    app.use("/api", localApi, accounts.gate, express.json());
    app.use("/api/account", accounts.api);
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
    return { call, start, accounts: deps.accounts, accountFile, setOwner: (value: NodeJS.ProcessEnv) => { owner = value; } };
}

test("sign-in round trip: only the starting browser finishes, the session gates the API, and sign-out ends it", async t => {
    let nonce = "";
    const { call, start } = await serve(t, { exchange: async (_s, code, verifier) => {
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
    // The browser that finishes at Google never had the WebView's attempt cookie. It goes on through the hand-back
    // address, which the hosted site's sign-in gate guards, so it arrives there with the gate's session.
    const back = await call(`/account/google/callback?state=${attempt.url.searchParams.get("state")}&code=auth-code`);
    assert.equal(back.status, 303);
    assert.equal(back.headers.getSetCookie().some(value => value.startsWith("ps_session=")), false, "the phone's browser gets no session");
    const handback = back.headers.get("location")!;
    assert.match(handback, /^\/account\/google\/app-handback\?code=/);
    const handed = await call(handback, { cookie: "AppServiceAuthSession=gate-session" });
    assert.equal(handed.status, 200);
    assert.match(await (await call(handback, { cookie: "AppServiceAuthSession=someone-else" })).text(), /outcome=failed/, "a hand-back passes the browser once");
    const link = new URL((await handed.text()).match(/href="(pokescout:[^"]+)"/)![1].replace(/&amp;/g, "&"));
    assert.equal(link.searchParams.get("outcome"), "ok");
    assert.match(link.searchParams.get("origin")!, /^http:\/\/127\.0\.0\.1:\d+$/);
    const code = link.searchParams.get("code")!;
    assert.ok(code.length >= 40);

    const stranger = await call(`/account/google/app-finish?code=${code}`);
    const strangerPage = await stranger.text();
    assert.match(strangerPage, /Sign-in didn't finish/, "a hand-back without the WebView's attempt cookie fails");
    assert.match(strangerPage, /href="\/account\/google\/app-start"/, "with a way to try again instead of a loop back to the gate");
    assert.equal(stranger.headers.getSetCookie().some(value => value.startsWith("ps_session=")), false);
    assert.match(await (await call(`/account/google/app-finish?code=${code}`, { cookie: attempt.cookie })).text(), /Sign-in didn't finish/,
        "a hand-back is single-use, even after a failed try");

    const again = await start(app);
    nonce = again.url.searchParams.get("nonce")!;
    const secondBack = await call(`/account/google/callback?state=${again.url.searchParams.get("state")}&code=auth-code`);
    const html = await (await call(secondBack.headers.get("location")!, { cookie: "AppServiceAuthSession=gate-session" })).text();
    const second = new URL(html.match(/href="(pokescout:[^"]+)"/)![1].replace(/&amp;/g, "&")).searchParams.get("code")!;
    const done = await call(`/account/google/app-finish?code=${second}`, { cookie: again.cookie });
    assert.equal(done.status, 303);
    assert.equal(done.headers.get("location"), "/?signin=ok");
    // The WebView gets the gate's session from the browser, lasting past the app closing, along with Pokescout's own.
    const gate = done.headers.getSetCookie().find(value => value.startsWith("AppServiceAuthSession="))!;
    assert.match(gate, /^AppServiceAuthSession=gate-session; Max-Age=28800; Path=\/;.*HttpOnly; Secure; SameSite=None/);
    const session = done.headers.getSetCookie().find(value => value.startsWith("ps_session="))!.split(";")[0];
    assert.deepEqual(await (await call("/api/ping", { cookie: session })).json(), { account: "andrew@example.com" });

    const declined = await start(app);
    const cancel = await (await call(`/account/google/callback?state=${declined.url.searchParams.get("state")}&error=access_denied`)).text();
    assert.match(cancel, /outcome=declined/);
    assert.doesNotMatch(cancel, /code=/);

    // A signed-out WebView (sent here by MainActivity) starts an app attempt by plain navigation and goes to Google.
    const started = await call("/account/google/app-start");
    assert.equal(started.status, 302);
    const google = new URL(started.headers.get("location")!);
    assert.equal(google.origin + google.pathname, "https://accounts.google.com/o/oauth2/v2/auth");
    assert.match(started.headers.get("set-cookie")!, /^ps_signin=[^;]+;.*Path=\/account\/google;/);
    nonce = google.searchParams.get("nonce")!;
    const fromStart = await call(`/account/google/callback?state=${google.searchParams.get("state")}&code=auth-code`);
    // Locally there is no gate: the hand-back goes on without its cookie, and the WebView gets none.
    const local = new URL((await (await call(fromStart.headers.get("location")!)).text()).match(/href="(pokescout:[^"]+)"/)![1].replace(/&amp;/g, "&"));
    assert.equal(local.searchParams.get("outcome"), "ok", "it is an app attempt: the browser is handed back to the app");
    const localDone = await call(`/account/google/app-finish?code=${local.searchParams.get("code")}`, { cookie: started.headers.get("set-cookie")!.split(";")[0] });
    assert.equal(localDone.headers.get("location"), "/?signin=ok");
    assert.equal(localDone.headers.getSetCookie().some(value => value.startsWith("AppServiceAuthSession=")), false);
});

test("only the owner's Google account passes: verified email and, once set, the permanent Google ID", () => {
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

test("any other Google account is turned away at the callback and no account record is made for it", async t => {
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

    const app = "Mozilla/5.0 (Linux; Android 15; wv) Chrome/140 Mobile PokescoutApp/1";
    const phone = await start(app);
    claims = good(phone.url.searchParams.get("nonce")!, { sub: "google-3", email: "someone@example.com" });
    const html = await (await call(`/account/google/callback?state=${phone.url.searchParams.get("state")}&code=auth-code`)).text();
    assert.match(html, /outcome=private/); assert.doesNotMatch(html, /code=/);
    assert.match(html, /Pokescout is private/);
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
