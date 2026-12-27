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
    const state = { gate: undefined as Promise<void> | undefined, holdNextCheck: undefined as Promise<void> | undefined, admitting: 0, begun: 0, running: new Set<string>(), started: [] as string[], checks: 0, checking: 0, slow: false };
    const owners = new Map<string, string>(), end = Promise.withResolvers<void>();
    const wait = async () => { state.admitting++; await state.gate; };
    const app = express().use(express.json()).use((req, res, next) => { res.locals.account = { id: req.get("X-Account") ?? "one" }; next(); }).use(cardSearchRoutes({
        withFinish: async body => body,
        access: { begin: async (_req: unknown, res: any, searchId: string) => { state.begun++; await wait(); owners.set(searchId, res.locals.account.id); return searchId; },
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
                if (state.slow) await once(signal!, "abort");
                state.checking--;
                return { status: "partial", note: "", evaluation: null };
            },
        },
    }));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => { end.resolve(); server.closeAllConnections(); server.close(); });
    const post = (path: string, body: object, account = "one") => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}${path}`,
        { method: "POST", headers: { "Content-Type": "application/json", "X-Account": account }, body: JSON.stringify(body), signal: AbortSignal.timeout(8000) });
    const until = async (ready: () => boolean) => { for (let i = 0; i < 200 && !ready(); i++) await new Promise(resolve => setTimeout(resolve, 10)); assert.ok(ready()); };
    return { state, post, until, owners, id: (response: Response) => response.headers.get("X-Search-Id")! };
}

test("Stop reaches a search the server is still accepting, or hasn't received yet", async t => {
    const { state, post, until } = await serve(t);
    const gate = Promise.withResolvers<void>(); state.gate = gate.promise;
    const attempt = randomUUID(), asking = post("/run", { ...card, attempt });
    await until(() => state.admitting === 1);
    assert.equal((await post("/run/stop", { attempt })).status, 204);
    gate.resolve();
    assert.equal((await asking).status, 409);
    // The two requests can also arrive the other way around.
    const early = randomUUID();
    await post("/run/stop", { attempt: early });
    assert.equal((await post("/run", { ...card, attempt: early })).status, 409);
    assert.equal(state.begun, 1, "a request already stopped uses none of the day's searches");
    assert.deepEqual(state.started, []);
});

test("Stop pressed while a search is being continued keeps the continuation from starting", async t => {
    const { state, post, until, owners } = await serve(t);
    const searchId = randomUUID(), attempt = randomUUID(), gate = Promise.withResolvers<void>();
    owners.set(searchId, "one"); state.holdNextCheck = gate.promise;
    const continuing = post("/run/continue", { searchId, attempt });
    await until(() => state.admitting === 1);
    assert.equal((await post("/run/stop", { searchId, attempt })).status, 204);
    gate.resolve();
    const answer = await continuing; await answer.text();
    assert.equal(answer.status, 409);
    assert.equal(state.checks, 0);
});

test("a search that takes another's place stops it, unless both are the same", async t => {
    const { state, post, until, id } = await serve(t);
    const [one, two, three, four] = Array.from({ length: 4 }, () => randomUUID());
    const first = await post("/run", { ...card, attempt: one });
    const same = await post("/run", { ...card, attempt: two, replaces: one });
    assert.equal(id(same), id(first));
    assert.deepEqual([...state.running], [card.name], "the same card goes on, and isn't paid for twice");
    // Someone else can't stop it by its name.
    await (await post("/run/stop", { attempt: two }, "two")).text();
    assert.equal(state.running.size, 1);
    await post("/run", { ...card, name: "Shining Magikarp", attempt: three, replaces: two });
    await until(() => state.running.size === 1);
    assert.deepEqual([...state.running], ["Shining Magikarp"]);
    // The page sends this when the new search never got an answer.
    await post("/run/stop", { attempt: three, keep: four });
    await until(() => state.running.size === 0);
    assert.deepEqual(state.started, [card.name, "Shining Magikarp"]);
});

test("a Stop that comes late ends only the run it was pressed for", async t => {
    const { state, post, until, owners } = await serve(t);
    const searchId = randomUUID(), [one, two, three] = Array.from({ length: 3 }, () => randomUUID());
    owners.set(searchId, "one"); state.slow = true;
    const first = post("/run/continue", { searchId, attempt: one });
    await until(() => state.checking === 1);
    // The Stop is held up. Going on again joins the run that is still working, so its Stop no longer counts.
    const second = post("/run/continue", { searchId, attempt: two, instead: one });
    await (await second).body!.cancel();
    await post("/run/stop", { attempt: one });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(state.checking, 1);
    // A Stop that did arrive ends it, and going on starts it again even before it has wound down.
    await post("/run/stop", { attempt: two });
    const third = await post("/run/continue", { searchId, attempt: three, instead: two });
    await until(() => state.checks === 2);
    await post("/run/stop", { attempt: two }); await post("/run/stop", { attempt: one });
    await new Promise(resolve => setTimeout(resolve, 50));
    assert.equal(state.checking, 1, "the newer run goes on");
    await post("/run/stop", { attempt: three });
    await until(() => state.checking === 0);
    await third.text(); await (await first).text();
});

test("a page that lost the answer finds its search by its own name for it, or can be sure it never starts", async t => {
    const { state, post, until, id } = await serve(t);
    const attempt = randomUUID(), gate = Promise.withResolvers<void>(); state.gate = gate.promise;
    const asking = post("/run", { ...card, attempt });
    await until(() => state.admitting === 1);
    assert.equal((await post("/run/continue", { attempt, follow: true })).status, 503, "still being accepted: ask again");
    gate.resolve();
    const first = await asking, found = await post("/run/continue", { attempt, follow: true });
    assert.equal(id(found), id(first));
    assert.equal((await post("/run/continue", { attempt, follow: true }, "two")).status, 409, "only its own account finds it");
    const lost = randomUUID();
    assert.equal((await post("/run/continue", { attempt: lost, follow: true })).status, 409);
    assert.equal((await post("/run", { ...card, name: "Lost", attempt: lost })).status, 409, "a request that arrives after that doesn't start");
    assert.deepEqual(state.started, [card.name]);
    await found.body!.cancel(); await first.body!.cancel();
    await post("/run/stop", { attempt });
});

test("a continuation whose answer was lost is found again, and the same request coming late starts nothing", async t => {
    const { state, post, until, owners } = await serve(t);
    const searchId = randomUUID(), attempt = randomUUID(), gate = Promise.withResolvers<void>();
    owners.set(searchId, "one"); state.holdNextCheck = gate.promise;
    const continuing = post("/run/continue", { searchId, attempt });
    await until(() => state.admitting === 1);
    assert.equal((await post("/run/continue", { searchId, attempt, follow: true })).status, 503);
    gate.resolve();
    await (await continuing).text();
    const found = await post("/run/continue", { searchId, attempt, follow: true });
    assert.equal(found.status, 200); await found.text();
    await (await post("/run/continue", { searchId, attempt })).text();
    assert.equal(state.checks, 1);
});
