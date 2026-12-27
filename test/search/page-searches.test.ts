import assert from "node:assert/strict";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import test, { type TestContext } from "node:test";
import express from "express";
import { cardSearchRoutes } from "../../server/search/routes.ts";

const card = { name: "Shining Gyarados", set: "Neo Revelation", number: "65/64", grader: "raw", finish: "holo", condition: "any" };
const graded = { name: "Charizard", number: "4/102", set: "Base Set", year: 1999, grader: "PSA", grade: "9", minPrice: null, maxPrice: null };

/** A server whose account check waits for `gate`, so a request can be caught while it is still being accepted. */
async function serve(t: TestContext) {
    const state = { gate: undefined as Promise<void> | undefined, holdNextCheck: undefined as Promise<void> | undefined, admitting: 0, begun: 0, running: new Set<string>(), started: [] as string[], checks: 0, checking: 0, slow: false, ending: undefined as Promise<void> | undefined };
    const owners = new Map<string, string>(), end = Promise.withResolvers<void>();
    const wait = async () => { state.admitting++; await state.gate; };
    const app = express().use(express.json()).use((req, res, next) => { res.locals.account = { id: req.get("X-Account") ?? "one" }; next(); }).use(cardSearchRoutes({
        prepare: (async () => ({})) as any,
        withFinish: async body => body,
        access: { prepare: async () => randomUUID(), begin: async (_req: unknown, res: any, searchId: string) => { state.begun++; await wait(); owners.set(searchId, res.locals.account.id); return searchId; },
            allowed: async (res: any, searchId: string) => {
                const hold = state.holdNextCheck; state.holdNextCheck = undefined;
                if (hold) { state.admitting++; await hold; }
                return owners.get(searchId) === res.locals.account.id;
            } } as any,
        search: (async (criteria: any, signal: AbortSignal) => {
            state.started.push(criteria.name); state.running.add(criteria.name);
            await Promise.race([end.promise, once(signal, "abort")]);
            state.running.delete(criteria.name);
            throw new Error("Nothing to show");
        }) as any,
        run: {
            inventory: (async (searchId: string) => ({ criteria: graded, data: { searchId, query: "Charizard", checkedAt: "2026-11-27T16:00:00Z", shippingDestination: null, totalFound: 0, searched: 0,
                detailChecks: 0, excluded: 0, verified: [], candidates: [], best: null, identityCandidateIds: [] } })) as any,
            graded: async (_search, _emit, signal) => {
                state.checks++; state.checking++;
                if (state.slow) { await once(signal!, "abort"); await state.ending; }
                state.checking--;
                return { status: "partial", note: "", evaluation: null };
            },
        },
    }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => { end.resolve(); server.closeAllConnections(); server.close(); });
    const post = (path: string, body: object, account = "one", signal = AbortSignal.timeout(8000)) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
        { method: "POST", headers: { "Content-Type": "application/json", "X-Account": account }, body: JSON.stringify(body), signal });
    const until = async (ready: () => boolean) => { for (let i = 0; i < 200 && !ready(); i++) await new Promise(resolve => setTimeout(resolve, 10)); assert.ok(ready()); };
    return { state, post, until, owners, id: (response: Response) => response.headers.get("X-Search-Id")! };
}

const page = randomUUID(), pause = () => new Promise(resolve => setTimeout(resolve, 50));

test("Stop reaches a search the server is still accepting, or hasn't received yet", async t => {
    const { state, post, until } = await serve(t);
    const gate = Promise.withResolvers<void>(); state.gate = gate.promise;
    const asking = post("/run", { ...card, page, turn: 1 });
    await until(() => state.admitting === 1);
    assert.equal((await post("/run/stop", { page, turn: 1 })).status, 204);
    gate.resolve();
    assert.equal((await asking).status, 409);
    // The two requests can also arrive the other way around.
    await post("/run/stop", { page, turn: 2 });
    assert.equal((await post("/run", { ...card, page, turn: 2 })).status, 409);
    assert.equal(state.begun, 1, "a request already stopped uses none of the day's searches");
    assert.deepEqual(state.started, []);
});

test("Stop pressed while a search is being continued keeps the continuation from starting", async t => {
    const { state, post, until, owners } = await serve(t);
    const searchId = randomUUID(), gate = Promise.withResolvers<void>();
    owners.set(searchId, "one"); state.holdNextCheck = gate.promise;
    const continuing = post("/run/continue", { searchId, page, turn: 1 });
    await until(() => state.admitting === 1);
    await post("/run/stop", { page, turn: 1 });
    gate.resolve();
    assert.equal((await continuing).status, 409);
    assert.equal(state.checks, 0);
});

test("Stop, go on, and Stop again while the first run is still ending starts nothing", async t => {
    const { state, post, until, owners } = await serve(t);
    const searchId = randomUUID(), ending = Promise.withResolvers<void>();
    owners.set(searchId, "one"); state.slow = true; state.ending = ending.promise;
    const first = post("/run/continue", { searchId, page, turn: 1 });
    await until(() => state.checking === 1);
    await post("/run/stop", { page, turn: 1 });
    const second = post("/run/continue", { searchId, page, turn: 2 });
    await pause();
    await post("/run/stop", { page, turn: 2 });
    ending.resolve();
    assert.equal((await second).status, 409);
    await (await first).text();
    assert.equal(state.checks, 1);
});

test("a Stop that comes late ends only what was asked for before it", async t => {
    const { state, post, until, owners } = await serve(t);
    const searchId = randomUUID();
    owners.set(searchId, "one"); state.slow = true;
    const first = post("/run/continue", { searchId, page, turn: 1 });
    await until(() => state.checking === 1);
    // The Stop is held up. Going on joins the run that is still working.
    const second = await post("/run/continue", { searchId, page, turn: 2 });
    await post("/run/stop", { page, turn: 1 }); await pause();
    assert.equal(state.checking, 1);
    // One that did arrive ends it, and going on starts it again.
    await post("/run/stop", { page, turn: 2 });
    const third = await post("/run/continue", { searchId, page, turn: 3 });
    await until(() => state.checks === 2);
    await post("/run/stop", { page, turn: 2 }); await post("/run/stop", { page, turn: 1 }); await pause();
    assert.equal(state.checking, 1, "the newer run goes on");
    await post("/run/stop", { page, turn: 3 });
    await until(() => state.checking === 0);
    for (const response of [await first, second, third]) await response.text();
});

test("a new search ends its page's last one, from the moment its words are read, and no other page's", async t => {
    const { state, post, until, id } = await serve(t);
    const other = randomUUID(), names = () => [...state.running].sort();
    const mine = await post("/run", { ...card, page, turn: 1 });
    await post("/run", { ...card, name: "Phone", page: other, turn: 9 });
    await post("/run", { ...card, name: "Script" });
    await post("/run", { ...card, name: "Someone else", page, turn: 5 }, "two");
    assert.equal(state.running.size, 4);
    // The page never has to send a Stop, or to know its last search.
    await post("/interpret", { input: "shining magikarp", page, turn: 2 });
    await until(() => !state.running.has(card.name));
    assert.deepEqual(names(), ["Phone", "Script", "Someone else"]);
    await post("/run", { ...card, name: "Magikarp", page, turn: 2 });
    assert.deepEqual(names(), ["Magikarp", "Phone", "Script", "Someone else"]);
    // Without its words being read first, such as another printing.
    await post("/run", { ...card, name: "Gyarados", page, turn: 3 });
    await until(() => !state.running.has("Magikarp"));
    assert.equal((await post("/run", { ...card, name: "Old", page, turn: 2 })).status, 409, "an older request that arrives late starts nothing");
    assert.deepEqual(names(), ["Gyarados", "Phone", "Script", "Someone else"]);
    await mine.text();
    assert.ok(id(mine));
});

test("two pages on the same search stop it only when both have", async t => {
    const { state, post, until, id } = await serve(t);
    const other = randomUUID();
    const first = await post("/run", { ...card, page, turn: 1 }), second = await post("/run", { ...card, page: other, turn: 1 });
    assert.equal(id(second), id(first));
    await post("/run/stop", { page, turn: 1 }); await pause();
    assert.equal(state.running.size, 1);
    await post("/run/stop", { page: other, turn: 1 });
    await until(() => state.running.size === 0);
    // A page from before this still stops by the search's id.
    const old = await post("/run", card);
    await post("/run/stop", { searchId: id(old) });
    await until(() => state.running.size === 0);
    assert.equal(state.started.length, 2);
});

test("a page that lost the answer finds its search again, or can be sure it never starts", async t => {
    const { state, post, until, id, owners } = await serve(t);
    const gate = Promise.withResolvers<void>(), follow = true; state.gate = gate.promise;
    const asking = post("/run", { ...card, page, turn: 1 });
    await until(() => state.admitting === 1);
    assert.equal((await post("/run/continue", { page, turn: 1, follow })).status, 503, "still being accepted: ask again");
    gate.resolve();
    const first = await asking, found = await post("/run/continue", { page, turn: 1, follow });
    assert.equal(id(found), id(first));
    assert.equal((await post("/run/continue", { page, turn: 1, follow }, "two")).status, 409, "only its own account finds it");
    // Reloaded, then stopped before that was accepted.
    await post("/run/stop", { page, turn: 1 });
    await until(() => state.running.size === 0);
    assert.equal((await post("/run/continue", { page, turn: 2, follow })).status, 409);
    assert.equal((await post("/run", { ...card, page, turn: 2 })).status, 409, "a request that arrives after that doesn't start");
    // A continuation can lose its answer too.
    const searchId = randomUUID(), held = Promise.withResolvers<void>();
    owners.set(searchId, "one"); state.holdNextCheck = held.promise;
    const continuing = post("/run/continue", { searchId, page, turn: 3 });
    await until(() => state.admitting === 2);
    assert.equal((await post("/run/continue", { searchId, page, turn: 3, follow })).status, 503);
    held.resolve();
    await (await continuing).text();
    assert.equal((await post("/run/continue", { searchId, page, turn: 3, follow })).status, 200);
    await (await post("/run/continue", { searchId, page, turn: 3 })).text();
    assert.equal(state.checks, 1, "the same request coming twice starts nothing");
});

test("a request turned away after its page closed isn't waited for", async t => {
    const { state, post, until, owners } = await serve(t);
    const searchId = randomUUID(), held = Promise.withResolvers<void>(), leaving = new AbortController();
    owners.set(searchId, "two"); state.holdNextCheck = held.promise;
    const asking = post("/run/continue", { searchId, page, turn: 1 }, "one", leaving.signal).catch(() => null);
    await until(() => state.admitting === 1);
    leaving.abort(); await asking; await pause();
    held.resolve(); await pause();
    assert.notEqual((await post("/run/continue", { searchId, page, turn: 1, follow: true })).status, 503);
});
