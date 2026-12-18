import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import { accountRoutes } from "../../server/accounts/routes.ts";
import { createAccountStore } from "../../server/accounts/users.ts";
import { createSessionStore } from "../../server/accounts/sessions.ts";
import { createBalanceStore } from "../../server/accounts/balance.ts";
import { createSearchAccess } from "../../server/accounts/search-access.ts";
import { cardSearchRoutes } from "../../server/search/routes.ts";

// Two tabs of one browser share its cookies. Plain requests with one cookie jar
// cover the same server paths as a real browser, without needing Chrome.
test("two tabs share one free search across sign-outs and respect the shared daily cap", async t => {
    const accounts = createAccountStore(), balance = createBalanceStore();
    const settings = { clientId: "offline-client", clientSecret: "offline-secret" };
    let nonce: string | null = null;
    const login = accountRoutes({
        accounts, balance, sessions: createSessionStore(), required: () => true, settings: () => settings, now: Date.now,
        exchange: async () => {
            const claims = { iss: "https://accounts.google.com", aud: settings.clientId, sub: "offline-user",
                email: "collector@example.com", email_verified: true, nonce, exp: Math.floor(Date.now() / 1000) + 600 };
            return "e30." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".fixture";
        },
    });
    let committedUsd = 1;
    const access = createSearchAccess({ balance, required: () => true, vpn: async () => false,
        daily: async () => ({ limitUsd: 1, committedUsd }) });
    const started: string[] = [];
    let interpretations = 0;
    const app = express().use(express.json());
    app.use("/api/account", login.api);
    app.use(login.callback);
    app.use("/api/card-search", login.requireSignIn, cardSearchRoutes({ access,
        prepare: async () => { interpretations++; throw new Error("Unexpected interpretation"); },
        search: async (criteria: any, _signal, _onBatch, options) => {
            started.push(options!.searchId!);
            return { query: criteria.name, candidates: [] } as any;
        },
    }));
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const jar = new Map<string, string>();
    async function send(path: string, body?: unknown) {
        const response = await fetch(base + path, { method: body === undefined ? "GET" : "POST", redirect: "manual",
            headers: { "Content-Type": "application/json", cookie: [...jar].map(([k, v]) => `${k}=${v}`).join("; ") },
            body: body === undefined ? undefined : JSON.stringify(body) });
        for (const line of response.headers.getSetCookie()) {
            const [pair] = line.split(";"), at = pair.indexOf("=");
            const name = pair.slice(0, at), value = pair.slice(at + 1);
            if (!value || /expires=Thu, 01 Jan 1970/i.test(line)) jar.delete(name); else jar.set(name, value);
        }
        const text = await response.text();
        return { status: response.status, location: response.headers.get("location"), body: response.headers.get("content-type")?.includes("json") ? JSON.parse(text) : null };
    }
    async function signIn() {
        const start = await send("/api/account/google/start", {});
        const params = new URL(start.body.authorizationUrl).searchParams;
        nonce = params.get("nonce");
        const back = await send(`/account/google/callback?code=offline&state=${params.get("state")}`);
        assert.equal(back.location, "/?signin=ok");
    }
    const search = (name: string) => send("/api/card-search", { name, number: "2/102", set: "Base Set", grader: "raw" });
    const status = async () => (await send("/api/account")).body.searches;

    await signIn();
    assert.equal((await status()).freeToday, true);
    assert.equal((await status()).paid, 0);
    for (const result of [await send("/api/card-search/interpret", { input: "Lugia" }), await search("Lugia")]) {
        assert.equal(result.status, 402);
        assert.equal(result.body.reason, "budget");
    }
    assert.equal(interpretations, 0);
    assert.equal(started.length, 0);
    assert.equal((await status()).freeToday, true);
    committedUsd = 0;
    const replies = await Promise.all([search("Blastoise"), search("Ampharos")]);
    assert.deepEqual(replies.map(r => r.status).sort(), [200, 402]);
    assert.equal(replies.find(r => r.status === 402)!.body.code, "NO_SEARCHES_LEFT");
    assert.equal(started.length, 1);
    const ledger = (await balance.snapshot()).searches;
    assert.deepEqual(Object.keys(ledger), started);
    assert.equal(ledger[started[0]].kind, "free");
    await send("/api/account/sign-out", {});
    assert.equal((await search("Mew")).status, 401);
    await signIn();
    assert.deepEqual(Object.keys((await accounts.snapshot()).accounts), [ledger[started[0]].accountId]);
    assert.equal((await status()).freeToday, false);
    assert.equal((await search("Mew")).status, 402);
    assert.equal(started.length, 1);
});
