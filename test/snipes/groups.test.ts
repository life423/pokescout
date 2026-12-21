import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import type { SniperJob, SniperStatus } from "../../shared/sniper.ts";
import { createSnipeGroups, enforceWinLimits, GroupError } from "../../server/snipes/groups.ts";

const base = Date.parse("2026-12-20T20:00:00Z");
function job(id: string, endOffsetMs: number, status: SniperStatus = "ARMED"): SniperJob {
    return {
        id, status, message: "", updatedAt: new Date(base).toISOString(), mode: "sandbox", maxBid: 100, leadSeconds: 6,
        quote: { itemId: `v1|${id}|0`, url: "", title: `Card ${id}`, endTime: new Date(base + endOffsetMs).toISOString(), checkedAt: new Date(base).toISOString(), currentBid: 10, minimumBid: 11, shipping: 5 },
    };
}

async function setup(jobs: SniperJob[]) {
    const dir = await mkdtemp(path.join(os.tmpdir(), "snipe-groups-"));
    const groups = createSnipeGroups({ file: path.join(dir, "groups.json"), now: () => base, jobs: async () => jobs });
    return { groups, done: () => rm(dir, { recursive: true, force: true }) };
}

test("groups keep auctions at least a minute apart and move a snipe between groups", async () => {
    const jobs = [job("1", 600_000), job("2", 630_000), job("3", 700_000), job("4", 900_000, "SUBMITTED")];
    const { groups, done } = await setup(jobs);
    try {
        const a = await groups.create({ name: "  Base set  holos ", winLimit: 1 });
        assert.equal(a.name, "Base set holos");
        await groups.addJob(a.id, "1");
        await assert.rejects(groups.addJob(a.id, "2"), (error: GroupError) => error.status === 409 && /fire at least a minute/.test(error.message));
        await groups.addJob(a.id, "3");
        await assert.rejects(groups.addJob(a.id, "4"), /Only scheduled/);
        // Ends exactly a minute after #3, but a 6-second lead fires it 54 s after #3 ends: too close.
        jobs.push(job("5", 760_000));
        await assert.rejects(groups.addJob(a.id, "5"), /fire at least a minute/);
        jobs.push(job("6", 766_000));
        await groups.addJob(a.id, "6");
        const b = await groups.create({ name: "Other", winLimit: 2 });
        await groups.addJob(b.id, "3");
        const [first, second] = await groups.list();
        assert.deepEqual(first.jobIds, ["1", "6"]);
        assert.deepEqual(second.jobIds, ["3"]);
        await assert.rejects(groups.create({ name: "", winLimit: 1 }), /Name the group/);
        await assert.rejects(groups.create({ name: "x", winLimit: 0 }), /Win limit/);
        assert.equal((await groups.update(b.id, { winLimit: 3 })).winLimit, 3);
        await groups.remove(a.id);
        assert.deepEqual((await groups.list()).map(group => group.name), ["Other"]);
    } finally { await done(); }
});

test("a group that reaches its wins cancels the rest of its scheduled snipes", async () => {
    const jobs = [job("1", 0, "SUBMITTED"), job("2", 120_000), job("3", 240_000), job("4", 360_000, "SUBMITTING"), job("5", 0)];
    const cancelled: string[] = [];
    const groups = [{ id: "g", name: "g", winLimit: 1, jobIds: ["1", "2", "3", "4"], createdAt: "" }];
    const result = await enforceWinLimits({
        groups, jobs, wins: id => id === "1",
        cancel: async id => { if (id === "3") throw new Error("started"); cancelled.push(id); },
    });
    assert.deepEqual(result, ["2"]);
    assert.deepEqual(cancelled, ["2"]);
    assert.deepEqual(await enforceWinLimits({ groups: [{ ...groups[0], winLimit: 2 }], jobs, wins: id => id === "1", cancel: async () => {} }), []);
});
