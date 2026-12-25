import "./fixtures/isolated-data.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import os from "node:os";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { ROOT } from "../server/lib/paths.ts";
import { createAccountStore } from "../server/accounts/users.ts";
import { createSessionStore } from "../server/accounts/sessions.ts";

const OWNER = { POKESCOUT_OWNER_EMAIL: "owner@example.com", POKESCOUT_OWNER_GOOGLE_SUB: "owner-sub" };

// The process holds the spending lease until exit. On Windows, removing
// its directory before the child exits fails with a sharing violation.
let stopApp: (() => Promise<void>) | undefined;
let appDirectory: string | undefined;
test.after(async () => {
    await stopApp?.();
    if (appDirectory) await fs.rm(appDirectory, { recursive: true, force: true });
});

async function boot(env: Record<string, string> = {}) {
    const child = spawn(process.execPath, ["--import", "tsx", "scripts/start.mjs"], {
        cwd: ROOT,
        env: { ...process.env, PORT: "0", POKEMON_FLIPPER_STORAGE: "file", DOTENV_CONFIG_PATH: path.join(process.env.POKEMON_FLIPPER_DATA_DIR!, "no-env-file"), ...OWNER, ...env },
        stdio: ["ignore", "pipe", "pipe"],
    });
    stopApp = async () => {
        if (child.exitCode !== null || child.signalCode !== null) return;
        const exit = once(child, "exit");
        child.kill();
        await exit;
    };
    return new Promise<string>((resolve, reject) => {
        let output = "";
        child.stderr.pipe(process.stderr, { end: false });
        child.stdout.on("data", chunk => {
            output += String(chunk);
            const match = /Server listening on (http:\/\/localhost:\d+)/.exec(output);
            if (match) { resolve(match[1]); }
        });
        child.once("error", error => { reject(error); });
        child.once("exit", code => { reject(new Error(`App exited with ${code}`)); });
    });
}

/** Every literal route path written in the server's routers and app.ts, so a new route is swept automatically. */
async function routePaths(): Promise<string[]> {
    const found = new Set<string>();
    async function walk(directory: string) {
        for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
            const file = path.join(directory, entry.name);
            if (entry.isDirectory()) await walk(file);
            else if (file.endsWith(".ts"))
                for (const match of (await fs.readFile(file, "utf8")).matchAll(/\.(?:get|post|put|delete|patch|all|use)\(\s*"(\/[^"]*)"/g))
                    found.add(match[1]!.replace(/:[A-Za-z]+/g, "x"));
        }
    }
    await walk(path.join(ROOT, "server"));
    return [...found].map(route => route.startsWith("/api") ? route : `/api${route}`);
}

let base: string, token: string;
// Use the same isolated app for both sides of the access check. The test runner
// bounds startup, and the child announces readiness on its ephemeral port.
test.before(async () => {
    const dir = appDirectory = await fs.mkdtemp(path.join(os.tmpdir(), "offline-owner-"));
    const account = await createAccountStore(path.join(dir, "accounts", "accounts.json"))
        .signIn({ subject: OWNER.POKESCOUT_OWNER_GOOGLE_SUB, email: OWNER.POKESCOUT_OWNER_EMAIL, name: "Owner" });
    token = await createSessionStore(path.join(dir, "accounts", "sessions.json")).start(account.id);
    base = await boot({ POKEMON_FLIPPER_DATA_DIR: dir });
}, { timeout: 60_000 });

test("[critical:auth] signed out, every API route answers 401 and only sign-in endpoints are open; other hosts are refused", { timeout: 30_000 }, async () => {
    const headers = { "X-Pokemon-Flipper": "1", "Content-Type": "application/json" };
    const malformed = await fetch(base + "/api/value/scan", { headers, method: "POST", body: "{" });
    assert.equal(malformed.status, 401, "authentication must precede parsing untrusted JSON");
    const routes = await routePaths();
    assert.ok(routes.length > 20, `found ${routes.length} routes`);
    for (const route of [...routes, "/api/deals", "/api/anything-new", "/api/"]) {
        if (/^\/api\/account(\/google\/start|\/sign-out)?$/.test(route)) continue;
        for (const method of ["GET", "POST"]) {
            const response = await fetch(base + route, { headers, method, ...(method === "POST" ? { body: "{}" } : {}) });
            assert.equal(response.status, 401, `${method} ${route}`);
        }
    }
    const health = await fetch(base + "/healthz");
    assert.equal(health.status, 200);
    assert.equal(await health.text(), "ok dev", "the health check shows the build and nothing else");
    const status = await fetch(base + "/api/account", { headers });
    assert.equal(status.status, 200);
    assert.equal((await status.json()).signInRequired, true);
    const start = await fetch(base + "/account/google/start", { redirect: "manual" });
    assert.equal(start.status, 303);
    assert.equal(start.headers.get("location"), "/?signin=failed", "Google isn't configured in tests");
    assert.equal((await fetch(base + "/api/card-search", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" })).status, 403, "the local-app marker is still required");

    const page = await fetch(base + "/");
    assert.equal(page.headers.get("x-frame-options"), "DENY");
    assert.equal(page.headers.get("x-content-type-options"), "nosniff");
    assert.equal(page.headers.get("referrer-policy"), "same-origin", "Azure's sign-in gate needs a same-origin Referer on POSTs");
    assert.match(page.headers.get("content-security-policy") ?? "", /frame-ancestors 'none'/);
    const port = new URL(base).port;
    for (const host of ["pokescout.example.com", "calm-river.trycloudflare.com", `192.168.1.20:${port}`]) {
        const code = await new Promise<number | undefined>((resolve, reject) => {
            http.get(`http://127.0.0.1:${port}/`, { headers: { Host: host } }, response => { response.resume(); resolve(response.statusCode); }).on("error", reject);
        });
        assert.equal(code, 421, host);
    }
});

test("[critical:session] the owner's session opens the API and retired workflows stay gone", async () => {
    const headers = { "X-Pokemon-Flipper": "1", "Content-Type": "application/json", Cookie: `ps_session=${token}` };
    assert.equal((await (await fetch(base + "/api/account", { headers })).json()).account.email, OWNER.POKESCOUT_OWNER_EMAIL);
    for (const route of ["/api/deals", "/api/deals/new", "/api/search-plan", "/api/listings/123/evaluate", "/api/camera/grade", "/api/shortlist", "/api/flip"]) {
        for (const method of ["GET", "POST"]) {
            const response = await fetch(base + route, { headers, method, ...(method === "POST" ? { body: "{}" } : {}) });
            assert.equal(response.status, 404, `${method} ${route}`);
        }
    }
    const replay = await fetch(base + "/api/dev/replay", { headers });
    assert.equal(replay.status, 200, "the replay banner check must not log a 404 in the console");
    assert.deepEqual(await replay.json(), { mode: "off" }, "outside replay it reveals nothing else");
    const queue = await fetch(base + "/api/sniper?mode=reminder", { headers });
    assert.equal(queue.status, 200);
    assert.deepEqual(await queue.json(), { jobs: [] });
    const invalidSearch = await fetch(base + "/api/card-search", { method: "POST", headers, body: "{}" });
    assert.equal(invalidSearch.status, 400);
    assert.match((await invalidSearch.json()).error, /card name/i);
});

// Last, because it stops the shared app. Windows ends a process outright, so there is no shutdown to check there.
test("a lookup already open when an update stops the app still gets its answer", { timeout: 60_000, skip: process.platform === "win32" }, async () => {
    const body = JSON.stringify({ catalogId: "pkmnprices-1", target: null });
    const answer = new Promise<{ status?: number; text: string }>((resolve, reject) => {
        const request = http.request(`${base}/api/value`, { method: "POST", headers: { "X-Pokemon-Flipper": "1", "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(body), Cookie: `ps_session=${token}` } }, response => {
            let text = "";
            response.setEncoding("utf8").on("data", chunk => { text += chunk; }).on("end", () => resolve({ status: response.statusCode, text })).on("error", reject);
        });
        request.on("error", reject);
        // Half the request, so the app is still working on it when it is told to stop.
        request.write(body.slice(0, 5));
        setTimeout(() => { void stopApp!(); }, 500);
        setTimeout(() => { request.end(body.slice(5)); }, 1500);
    });
    const { status, text } = await answer;
    assert.equal(status, 400);
    assert.match(text, /Choose a card/);
});
