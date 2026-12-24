import test from "node:test";
import assert from "node:assert/strict";
import { ApiRequestError, fetchCardValue, findCardForValue, request } from "../../client/src/api.ts";

// An app update takes the server away for a few seconds. Azure then answers with its own page, or the connection drops.
const card = { catalogId: "pkmnprices-12931", finish: "holo", target: { kind: "raw", condition: "any" } } as const;
const azure = () => new Response("upstream connect error", { status: 503 });
const json = (body: unknown, status = 200) => Response.json(body, { status });
const dropped = () => { throw new TypeError("Failed to fetch"); };

/** Plays one answer per request, with the waits between them skipped. */
function play(t: test.TestContext, answers: (() => Response)[]) {
    let calls = 0;
    t.mock.method(globalThis, "fetch", async () => answers[Math.min(calls++, answers.length - 1)]!());
    const real = globalThis.setTimeout;
    t.mock.method(globalThis, "setTimeout", ((run: () => void) => real(run, 0)) as typeof setTimeout);
    return () => calls;
}

test("a value lookup cut off by an update is asked again until the app is back", async t => {
    const calls = play(t, [azure, dropped, () => json({ estimate: { price: 15.99 } })]);
    const value = await fetchCardValue(card);
    assert.equal(value.estimate.price, 15.99);
    assert.equal(calls(), 3);
});

test("a value stream that ends before any price is asked again", async t => {
    const empty = () => new Response("", { headers: { "Content-Type": "application/x-ndjson" } });
    const calls = play(t, [empty, () => json({ estimate: { price: 15.99 } })]);
    assert.equal((await fetchCardValue(card)).estimate.price, 15.99);
    assert.equal(calls(), 2);
});

test("finding a card waits out an update too", async t => {
    const calls = play(t, [azure, () => json({ options: [] })]);
    assert.deepEqual((await findCardForValue("chansey")).options, []);
    assert.equal(calls(), 2);
});

test("the app's own refusal is shown at once, in its own words", async t => {
    const calls = play(t, [() => json({ error: "That card is not in the price catalog." }, 400)]);
    await assert.rejects(fetchCardValue(card), { message: "That card is not in the price catalog." });
    assert.equal(calls(), 1);
});

test("an app that stays away ends in a plain message, not endless retries", async t => {
    const calls = play(t, [azure]);
    await assert.rejects(fetchCardValue(card), (error: unknown) => error instanceof ApiRequestError && /being updated/.test(error.message));
    assert.equal(calls(), 6);
});

test("leaving the page stops the retries", async t => {
    const leave = new AbortController();
    const calls = play(t, [() => { leave.abort(); return azure(); }]);
    await assert.rejects(fetchCardValue(card, leave.signal));
    assert.equal(calls(), 1);
});

test("other requests, such as a purchase or a bid, are never sent twice", async t => {
    const calls = play(t, [azure]);
    await assert.rejects(request("/api/sniper", { method: "POST" }), ApiRequestError);
    assert.equal(calls(), 1);
});

test("late card pictures fill in one by one, and a line cut off by an update leaves the rest without one", async t => {
    const option = { catalogId: "pkmnprices-1", image: null, photo: "waiting" };
    const lines = (...events: unknown[]) => new Response(events.map(event => JSON.stringify(event) + "\n").join(""), { headers: { "Content-Type": "application/x-ndjson" } });
    const calls = play(t, [() => lines({ found: { input: "chansey", options: [option, option] } }, { index: 1, image: "https://x.test/b.webp" })]);
    const seen: unknown[] = [];
    const found = await findCardForValue("chansey", undefined, undefined, partial => seen.push(partial.options.map(item => item.photo ?? item.image)));
    assert.deepEqual(seen[0], ["waiting", "https://x.test/b.webp"]);
    assert.deepEqual(found.options.map(item => item.photo ?? item.image), ["none", "https://x.test/b.webp"]);
    assert.equal(calls(), 1, "the card is not asked for again");
});
