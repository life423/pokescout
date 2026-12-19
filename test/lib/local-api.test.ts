import { test } from "node:test";
import assert from "node:assert/strict";
import express from "express";
import http from "node:http";
import { localApi } from "../../server/lib/local-api.ts";
test("untrusted websites and simple GETs cannot reach provider work; local UI/CLI requests still work", async t => {
    const app = express(); let providerCalls = 0;
    app.use("/api", localApi); app.use(express.json());
    app.get("/api/sniper", (_req, res) => { providerCalls++; res.json({ ok: true }); });
    app.post("/api/sniper", (_req, res) => { providerCalls++; res.json({ ok: true }); });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const port = (server.address() as { port: number }).port;
    const base = `http://127.0.0.1:${port}`;
    for (const headers of [{}, { "X-Pokemon-Flipper": "1", Origin: "https://untrusted.example" }, { "X-Pokemon-Flipper": "1", Host: "rebound.example" }, { "X-Pokemon-Flipper": "1", "Sec-Fetch-Site": "cross-site" }] as Record<string, string>[]) {
        const status = await new Promise<number | undefined>((resolve, reject) => {
            const request = http.get(base + "/api/sniper?q=charizard", { headers }, response => { response.resume(); response.on("end", () => resolve(response.statusCode)); }); request.on("error", reject);
        });
        assert.equal(status, 403, JSON.stringify(headers));
    }
    assert.equal(providerCalls, 0);
    const headers = { "X-Pokemon-Flipper": "1", Origin: base };
    assert.equal((await fetch(base + "/api/sniper", { headers })).status, 200);
    assert.equal(providerCalls, 1);
});

test("tunnel names are refused even when the old POKESCOUT_PUBLIC_HOSTS setting is still in .env", async t => {
    const previous = process.env.POKESCOUT_PUBLIC_HOSTS;
    process.env.POKESCOUT_PUBLIC_HOSTS = "*.trycloudflare.com";
    t.after(() => { if (previous === undefined) delete process.env.POKESCOUT_PUBLIC_HOSTS; else process.env.POKESCOUT_PUBLIC_HOSTS = previous; });
    const app = express();
    app.set("trust proxy", "loopback");
    app.use("/api", localApi);
    app.get("/api/ping", (_req, res) => { res.json({ ok: true }); });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const port = (server.address() as { port: number }).port;
    const status = (headers: Record<string, string>) => new Promise<number | undefined>((resolve, reject) => {
        const request = http.get(`http://127.0.0.1:${port}/api/ping`, { headers: { "X-Pokemon-Flipper": "1", ...headers } }, response => {
            response.resume(); response.on("end", () => resolve(response.statusCode)); });
        request.on("error", reject);
    });
    const tunnel = "calm-river.trycloudflare.com";
    assert.equal(await status({ Host: tunnel, "X-Forwarded-Proto": "https", Origin: `https://${tunnel}` }), 403);
    assert.equal(await status({ Host: tunnel, "X-Forwarded-Proto": "https" }), 403);
    assert.equal(await status({ Host: `localhost:${port}` }), 200);
});

test("hosted, the API accepts the public name over https from its own origin only", async t => {
    const previous = process.env.POKESCOUT_PUBLIC_ORIGIN;
    process.env.POKESCOUT_PUBLIC_ORIGIN = "https://pokescout.example.com";
    t.after(() => { if (previous === undefined) delete process.env.POKESCOUT_PUBLIC_ORIGIN; else process.env.POKESCOUT_PUBLIC_ORIGIN = previous; });
    const app = express();
    app.set("trust proxy", "loopback");
    app.use("/api", localApi);
    app.get("/api/ping", (_req, res) => { res.json({ ok: true }); });
    const server = app.listen(0, "127.0.0.1");
    await new Promise<void>(resolve => server.once("listening", resolve));
    t.after(() => { server.closeAllConnections(); server.close(); });
    const port = (server.address() as { port: number }).port;
    const status = (headers: Record<string, string>) => new Promise<number | undefined>((resolve, reject) => {
        const request = http.get(`http://127.0.0.1:${port}/api/ping`, { headers: { "X-Pokemon-Flipper": "1", ...headers } }, response => {
            response.resume(); response.on("end", () => resolve(response.statusCode)); });
        request.on("error", reject);
    });
    const host = "pokescout.example.com";
    assert.equal(await status({ Host: host, "X-Forwarded-Proto": "https", Origin: `https://${host}` }), 200);
    assert.equal(await status({ Host: host }), 403, "plain http is refused");
    assert.equal(await status({ Host: host, "X-Forwarded-Proto": "https", Origin: "https://evil.example" }), 403);
    assert.equal(await status({ Host: "other.example.com", "X-Forwarded-Proto": "https" }), 403);
});
