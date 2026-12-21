import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { maxRequestsFromEnv, scanJustTcg } from "../../server/movers/scan.ts";

const KEY = "test-key-not-real";
const pages = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, "fixtures/justtcg-pages.json"), "utf8")) as Array<{ data: unknown[]; meta: unknown }>;

function fakeFetch(respond: (url: URL, call: number) => Response) {
    const calls: Array<{ url: URL; headers: Record<string, string> }> = [];
    const fn = (async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(String(input));
        calls.push({ url, headers: init?.headers as Record<string, string> });
        return respond(url, calls.length);
    }) as typeof fetch;
    return { fn, calls };
}
const json = (body: unknown, headers: Record<string, string> = {}, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } });
const noSleep = { sleep: async () => {} };

test("follows meta.cursor.next until has_more is false", async () => {
    const { fn, calls } = fakeFetch(url => {
        const cursor = url.searchParams.get("cursor");
        return json(cursor === null ? pages[0] : cursor === "page-2" ? pages[1] : pages[2], { "ratelimit-remaining": "900" });
    });
    const result = await scanJustTcg({ key: KEY, fetch: fn, ...noSleep });
    assert.equal(result.complete, true);
    assert.equal(result.stop, "done");
    assert.equal(result.requestsUsed, 3);
    assert.equal(result.cards.length, pages.reduce((sum, page) => sum + page.data.length, 0));
    assert.deepEqual(calls.map(call => call.url.searchParams.get("cursor")), [null, "page-2", "page-3"]);
    const first = calls[0]!;
    assert.equal(first.url.origin + first.url.pathname, "https://api.justtcg.com/v2/cards");
    assert.equal(first.url.searchParams.get("game"), "pokemon");
    assert.equal(first.url.searchParams.get("min_price"), "20");
    assert.equal(first.url.searchParams.get("limit"), "100");
    assert.equal(first.url.searchParams.get("include"), "periods.7d,periods.30d");
    assert.equal(first.headers["x-api-key"], KEY);
    assert.ok(!first.url.search.includes(KEY), "the key never goes in the URL");
});

test("stops at the request cap and reports the scan incomplete", async () => {
    let n = 0;
    const { fn, calls } = fakeFetch(() => json({ data: [{ id: String(++n) }], meta: { has_more: true, cursor: { next: "c" + n } } }));
    const result = await scanJustTcg({ key: KEY, fetch: fn, maxRequests: 5, ...noSleep });
    assert.equal(calls.length, 5);
    assert.equal(result.requestsUsed, 5);
    assert.equal(result.complete, false);
    assert.equal(result.stop, "cap");
    assert.equal(maxRequestsFromEnv(undefined), 120);
    assert.equal(maxRequestsFromEnv("90"), 90);
    assert.equal(maxRequestsFromEnv("nope"), 120);
    assert.equal(maxRequestsFromEnv("500"), 120, "never above 120");
});

test("stops early on 429", async () => {
    const { fn, calls } = fakeFetch((_url, call) => call === 1 ? json(pages[0]) : json({ error: "slow down" }, {}, 429));
    const result = await scanJustTcg({ key: KEY, fetch: fn, ...noSleep });
    assert.equal(calls.length, 2);
    assert.equal(result.stop, "rate-limit");
    assert.equal(result.complete, false);
});

test("stops early when the daily quota left drops below 50", async () => {
    const { fn, calls } = fakeFetch((_url, call) => json(pages[0], { "ratelimit-remaining": call === 1 ? "51" : "49" }));
    const result = await scanJustTcg({ key: KEY, fetch: fn, ...noSleep });
    assert.equal(calls.length, 2);
    assert.equal(result.stop, "quota");
    assert.equal(result.complete, false);
});

test("stops on a server error or a malformed page", async () => {
    const failing = fakeFetch(() => new Response("oops", { status: 500 }));
    assert.equal((await scanJustTcg({ key: KEY, fetch: failing.fn, ...noSleep })).stop, "error");
    const malformed = fakeFetch(() => json({ nope: true }));
    assert.equal((await scanJustTcg({ key: KEY, fetch: malformed.fn, ...noSleep })).stop, "error");
    const thrown = fakeFetch(() => { throw new TypeError("network down"); });
    assert.equal((await scanJustTcg({ key: KEY, fetch: thrown.fn, ...noSleep })).stop, "error");
});

test("spaces requests to stay under 50 a minute", async () => {
    const waits: number[] = [];
    const { fn } = fakeFetch(url => json(url.searchParams.get("cursor") === null ? pages[0] : url.searchParams.get("cursor") === "page-2" ? pages[1] : pages[2]));
    await scanJustTcg({ key: KEY, fetch: fn, sleep: async ms => { waits.push(ms); } });
    assert.deepEqual(waits, [1250, 1250], "no wait before the first request, then 1.25 s (48 a minute)");
});

test("refuses to run without a key", async () => {
    const { fn, calls } = fakeFetch(() => json(pages[0]));
    await assert.rejects(scanJustTcg({ key: undefined, fetch: fn, ...noSleep }), /JUSTTCG_API_KEY/);
    assert.equal(calls.length, 0);
});
