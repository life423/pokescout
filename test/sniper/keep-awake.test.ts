import assert from "node:assert/strict";
import test from "node:test";
import { keepAwakeWhileArmed } from "../../server/sniper/keep-awake.ts";
import type { SniperJob } from "../../shared/sniper.ts";

const job = (status: SniperJob["status"]) => ({ status } as SniperJob);

test("keeps the hosted app awake only while a snipe is scheduled", async t => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    const controller = new AbortController();
    t.after(() => controller.abort());
    let jobs = [job("ARMED")];
    const visits: string[] = [];
    keepAwakeWhileArmed({ origin: new URL("https://pokescout.example.com"), list: async () => jobs, signal: controller.signal,
        ping: async url => { visits.push(url); }, every: 5 });
    await Promise.resolve();
    t.mock.timers.tick(5);
    await Promise.resolve();
    assert.equal(visits.length, 2);
    assert.equal(visits[0], "https://pokescout.example.com/healthz");
    jobs = [job("SUBMITTED"), job("CANCELLED")];
    t.mock.timers.tick(15);
    await Promise.resolve();
    assert.equal(visits.length, 2, "nothing pending, so the app may sleep");
    controller.abort();
});

test("does nothing on a local install", async t => {
    t.mock.timers.enable({ apis: ["setInterval"] });
    let listed = false;
    keepAwakeWhileArmed({ origin: null, list: async () => { listed = true; return []; }, signal: new AbortController().signal });
    t.mock.timers.tick(240_000);
    await Promise.resolve();
    assert.equal(listed, false);
});
