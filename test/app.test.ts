import "./fixtures/isolated-data.ts";
import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { ROOT } from "../server/lib/paths.ts";
import { createAccountStore } from "../server/accounts/users.ts";
import { createSessionStore } from "../server/accounts/sessions.ts";

const OWNER = { POKESCOUT_OWNER_EMAIL: "owner@example.com", POKESCOUT_OWNER_GOOGLE_SUB: "owner-sub" };

async function boot(t: test.TestContext, env: Record<string, string> = {}) {
    const child = spawn(process.execPath, ["--import", "tsx", "scripts/start.mjs"], {
        cwd: ROOT,
        env: { ...process.env, PORT: "0", POKEMON_FLIPPER_STORAGE: "file", DOTENV_CONFIG_PATH: path.join(process.env.POKEMON_FLIPPER_DATA_DIR!, "no-env-file"), ...OWNER, ...env },
        stdio: ["ignore", "pipe", "pipe"],
    });
    t.after(() => { child.kill(); });
    return new Promise<string>((resolve, reject) => {
        let output = "";
        const timeout = setTimeout(() => reject(new Error("App startup timed out")), 10_000);
        child.stdout.on("data", chunk => {
            output += String(chunk);
            const match = /Server listening on (http:\/\/localhost:\d+)/.exec(output);
            if (match) { clearTimeout(timeout); resolve(match[1]); }
        });
        child.once("error", error => { clearTimeout(timeout); reject(error); });
        child.once("exit", code => { clearTimeout(timeout); reject(new Error(`App exited with ${code}`)); });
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

test("the account gate is mounted before every router, handler and body parser in app.ts", async () => {
    const source = await fs.readFile(path.join(ROOT, "server", "app.ts"), "utf8");
    const gate = source.indexOf('app.use("/api", accounts.gate);');
    assert.ok(gate > 0, "app.ts mounts accounts.gate on /api");
    // The one route ahead of it is the health check, which answers "ok <build>" and nothing else.
    const before = source.slice(0, gate).replace(/^app\.get\("\/healthz", .*$/m, "");
    assert.doesNotMatch(before, /app\.(get|post|put|delete|patch|all)\(/, "no route handler sits ahead of the gate");
    for (const line of before.split("\n").filter(line => /^\s*app\.use\(/.test(line)))
        assert.doesNotMatch(line, /Routes\(|\.api\b|\.callback\b|express\.json\(|express\.static\(|builtClient|vite/, `ahead of the gate: ${line.trim()}`);
});

test("signed out, every API route answers 401 and only sign-in endpoints are open; other hosts are refused", { timeout: 30_000 }, async t => {
    const base = await boot(t);
    const headers = { "X-Pokemon-Flipper": "1", "Content-Type": "application/json" };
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
    assert.equal((await fetch(base + "/api/account/google/start", { method: "POST", headers })).status, 409, "Google isn't configured in tests");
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

test("the owner's session opens the API and retired workflows stay gone", { timeout: 20_000 }, async t => {
    const dir = path.join(process.env.POKEMON_FLIPPER_DATA_DIR!, `owner-${Date.now()}`);
    const account = await createAccountStore(path.join(dir, "accounts", "accounts.json"))
        .signIn({ subject: OWNER.POKESCOUT_OWNER_GOOGLE_SUB, email: OWNER.POKESCOUT_OWNER_EMAIL, name: "Owner" });
    const token = await createSessionStore(path.join(dir, "accounts", "sessions.json")).start(account.id);
    const base = await boot(t, { POKEMON_FLIPPER_DATA_DIR: dir });
    const headers = { "X-Pokemon-Flipper": "1", "Content-Type": "application/json", Cookie: `ps_session=${token}` };
    assert.equal((await (await fetch(base + "/api/account", { headers })).json()).account.email, OWNER.POKESCOUT_OWNER_EMAIL);
    for (const route of ["/api/deals", "/api/deals/new", "/api/search-plan", "/api/listings/123/evaluate", "/api/camera/grade", "/api/shortlist", "/api/flip"]) {
        for (const method of ["GET", "POST"]) {
            const response = await fetch(base + route, { headers, method, ...(method === "POST" ? { body: "{}" } : {}) });
            assert.equal(response.status, 404, `${method} ${route}`);
        }
    }
    const queue = await fetch(base + "/api/sniper?mode=reminder", { headers });
    assert.equal(queue.status, 200);
    assert.deepEqual(await queue.json(), { jobs: [] });
    const invalidSearch = await fetch(base + "/api/card-search", { method: "POST", headers, body: "{}" });
    assert.equal(invalidSearch.status, 400);
    assert.match((await invalidSearch.json()).error, /card name/i);
});
