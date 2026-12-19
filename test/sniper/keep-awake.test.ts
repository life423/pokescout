import assert from "node:assert/strict";
import test from "node:test";
import { keepAwakeWhileArmed } from "../../server/sniper/keep-awake.ts";
import type { SniperJob } from "../../shared/sniper.ts";

const job = (status: SniperJob["status"]) => ({ status } as SniperJob);
const tick = () => new Promise(resolve => setTimeout(resolve, 15));

test("keeps the hosted app awake only while a snipe is scheduled", async t => {
    const controller = new AbortController();
    t.after(() => controller.abort());
    let jobs = [job("ARMED")];
    const visits: string[] = [];
    keepAwakeWhileArmed({ origin: new URL("https://pokescout.example.com"), list: async () => jobs, signal: controller.signal,
        ping: async url => { visits.push(url); }, every: 5 });
    await tick();
    assert.ok(visits.length >= 2);
    assert.equal(visits[0], "https://pokescout.example.com/healthz");
    jobs = [job("SUBMITTED"), job("CANCELLED")];
    await tick();
    const settled = visits.length;
    await tick();
    assert.equal(visits.length, settled, "nothing pending, so the app may sleep");
    controller.abort();
});

test("does nothing on a local install", async () => {
    let listed = false;
    keepAwakeWhileArmed({ origin: null, list: async () => { listed = true; return []; }, signal: new AbortController().signal });
    await tick();
    assert.equal(listed, false);
});
