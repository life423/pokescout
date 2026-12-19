import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import express from "express";
import { listenHost, rateLimit } from "../../server/lib/hardening.ts";

test("the server listens on loopback, and on 0.0.0.0 only inside a container", () => {
    assert.equal(listenHost({}, false), "127.0.0.1");
    assert.equal(listenHost({ POKESCOUT_LISTEN_HOST: "127.0.0.1" }, false), "127.0.0.1");
    assert.equal(listenHost({ POKESCOUT_LISTEN_HOST: "0.0.0.0" }, true), "0.0.0.0");
    assert.throws(() => listenHost({ POKESCOUT_LISTEN_HOST: "0.0.0.0" }, false), /inside a container/);
    for (const host of ["192.168.1.20", "::", "localhost.evil"])
        assert.throws(() => listenHost({ POKESCOUT_LISTEN_HOST: host }, true), /inside a container/, host);
});

test("the rate limit refuses past the cap with Retry-After and resets with the window", async t => {
    let clock = 0;
    const app = express().use(rateLimit({ windowMs: 60_000, max: 3, now: () => clock })).get("/", (_req, res) => { res.json({ ok: true }); });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/`;
    for (let i = 0; i < 3; i++) assert.equal((await fetch(url)).status, 200);
    clock = 15_000;
    const refused = await fetch(url);
    assert.equal(refused.status, 429);
    assert.equal(refused.headers.get("retry-after"), "45");
    assert.equal((await refused.json()).code, "RATE_LIMITED");
    clock = 60_000;
    assert.equal((await fetch(url)).status, 200);
});

test("pages opened on 127.0.0.1 move to localhost so the sign-in cookie is the same one; the API and sign-in returns stay put", async t => {
    const { localHostOnly } = await import("../../server/lib/hardening.ts");
    const app = express().use(localHostOnly).use((_req, res) => { res.send("ok"); });
    const server = app.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
    const port = (server.address() as AddressInfo).port;
    const page = await fetch(`http://127.0.0.1:${port}/?view=value`, { redirect: "manual" });
    assert.equal(page.status, 308);
    assert.equal(page.headers.get("location"), `http://localhost:${port}/?view=value`);
    for (const path of ["/api/account", "/account/google/callback?state=x", "/ebay/connection/callback"])
        assert.equal((await fetch(`http://127.0.0.1:${port}${path}`, { redirect: "manual" })).status, 200, path);
    assert.equal((await fetch(`http://127.0.0.1:${port}/`, { method: "POST", redirect: "manual" })).status, 200);
    assert.equal((await fetch(`http://localhost:${port}/`, { redirect: "manual" })).status, 200);
});

test("hosted, the app answers its one https public name and nothing wider", async () => {
    const { allowedHost, publicOrigin } = await import("../../server/lib/hardening.ts");
    const env = { POKESCOUT_PUBLIC_ORIGIN: "https://pokescout.drewclark.io" };
    assert.equal(allowedHost("pokescout.drewclark.io", "https", env), true);
    assert.equal(allowedHost("pokescout.drewclark.io", "http", env), false, "plain http is refused");
    for (const host of ["drewclark.io", "evil.pokescout.drewclark.io", "pokescout.drewclark.io.evil.com", "pokescout.happyhill-1234.eastus2.azurecontainerapps.io"])
        assert.equal(allowedHost(host, "https", env), false, host);
    assert.equal(allowedHost("localhost", "http", env), true);
    assert.equal(allowedHost("pokescout.drewclark.io", "https", {}), false, "nothing public without the setting");
    for (const value of ["http://pokescout.drewclark.io", "https://*.drewclark.io", "https://pokescout.drewclark.io:8443", "https://pokescout.drewclark.io/app", "pokescout.drewclark.io", "https://user@pokescout.drewclark.io", "https://localhost"])
        assert.equal(publicOrigin({ POKESCOUT_PUBLIC_ORIGIN: value }), null, value);
    assert.equal(publicOrigin({ POKESCOUT_PUBLIC_ORIGIN: "https://pokescout.drewclark.io/" })?.origin, "https://pokescout.drewclark.io");
});
