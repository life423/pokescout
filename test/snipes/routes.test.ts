import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import type { SniperJob } from "../../shared/sniper.ts";
import { createSnipeGroups } from "../../server/snipes/groups.ts";
import { snipeRoutes } from "../../server/snipes/routes.ts";

test("snipe routes list, create and guard groups", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "snipe-routes-"));
    const jobs: SniperJob[] = [];
    const groups = createSnipeGroups({ file: path.join(dir, "g.json"), jobs: async () => jobs });
    let changes = 0;
    const app = express().use(express.json()).use("/api/snipes", snipeRoutes({ groups, outcomes: { list: async () => [] }, jobs: async () => jobs, changed: () => { changes++; } }));
    const server = app.listen(0);
    const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/snipes`;
    const send = (method: string, at: string, body?: unknown) => fetch(url + at, { method, headers: { "Content-Type": "application/json" }, body: body && JSON.stringify(body) });
    try {
        const created = await send("POST", "/groups", { name: "Holos", winLimit: 2 });
        assert.equal(created.status, 201);
        const { group } = await created.json();
        assert.equal(changes, 1);
        const bad = await send("POST", "/groups", { name: "Holos", winLimit: 99 });
        assert.equal(bad.status, 400);
        assert.match((await bad.json()).error, /Win limit/);
        assert.equal((await send("POST", `/groups/${group.id}/snipes`, { jobId: "missing" })).status, 404);
        assert.equal((await send("PATCH", "/groups/nope", { name: "x" })).status, 404);
        const listed = await (await send("GET", "")).json();
        assert.deepEqual(listed.groups.map((entry: { name: string }) => entry.name), ["Holos"]);
        assert.equal((await send("DELETE", `/groups/${group.id}`)).status, 204);
    } finally {
        server.close();
        await rm(dir, { recursive: true, force: true });
    }
});
