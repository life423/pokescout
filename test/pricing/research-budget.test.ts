import "../fixtures/isolated-data.ts";
import { CREDIT_CAPS } from "../../server/value/service.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createPriceResearchBudget, DAILY_MARGIN, PriceResearchBudgetError, reservePriceRequest, worstCaseCredits,
    priceResearchSummary, assertPriceResearchAvailable, withPriceResearchSignal, getPriceResearchSignal, scriptName } from "../../server/pricing/research-budget.ts";
import { getBudgetContext, withProviderContext } from "../../server/lib/provider-context.ts";
import { ROOT } from "../../server/lib/paths.ts";

const execute = promisify(execFile);
const fileFor = (directory: string, id: string) => path.join(directory, `${createHash("sha256").update(id.toLowerCase()).digest("hex")}.json`);
async function temporary(t: TestContext) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pokemon-price-research-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    return directory;
}
test("[critical:credits] PKMNPrices blocks the first excess credit across restarts", async t => {
    const directory = await temporary(t);
    for (const [scope, limit] of [["value", 121], ["find", 100], ["prices", 2]] as const) {
        const context = { searchId: randomUUID(), creditCap: CREDIT_CAPS[scope] };
        const budget = createPriceResearchBudget({ directory });
        for (let i = 0; i < Math.floor(limit / 20); i++)
            await budget.reserve("/cards/1/listings/ebay?limit=20", context);
        for (let i = 0; i < limit % 20; i++) await budget.reserve("/cards/1", context);
        await assert.rejects(createPriceResearchBudget({ directory }).reserve("/cards/1", context),
            (error: unknown) => error instanceof PriceResearchBudgetError && error.reason === "LIMIT", scope);
    }
});

test("new searches record requests beyond the old cap across instances and restarts", async t => {
    const directory = await temporary(t), searchId = randomUUID();
    const a = createPriceResearchBudget({ directory }), b = createPriceResearchBudget({ directory });
    const attempts = 296;
    await a.assertAvailable(searchId); await a.summary(searchId);
    assert.deepEqual(await fs.readdir(directory), [], "an availability read is not a reservation or a cache-clearing write");
    await Promise.all(Array.from({ length: attempts }, (_, index) => (index % 2 ? a : b).reserve("/cards/one/listings/ebay?limit=20", { searchId })));
    const before = await fs.readFile(fileFor(directory, searchId), "utf8");
    const summary = await createPriceResearchBudget({ directory, now: () => Date.now() + 30 * 86400000 }).summary(searchId.toUpperCase());
    assert.equal(summary?.limit, null); assert.equal(summary?.used, attempts); assert.equal(summary?.remaining, null); assert.equal(summary?.pending, attempts);
    assert.equal(summary?.unreportedCreditAttempts, attempts); assert.equal(summary?.unreportedRowAttempts, attempts);
    await b.assertAvailable(searchId);
    assert.equal(await fs.readFile(fileFor(directory, searchId), "utf8"), before, "a read never rewrites the ledger");
    await b.reserve("/cards/another", { searchId: searchId.toUpperCase() });
    const other = randomUUID(); await a.reserve("/cards/one", { searchId: other });
    assert.equal((await a.summary(other))?.used, 1); assert.equal((await a.summary(searchId))?.used, attempts + 1);
});

test("independent processes preserve every reservation in the same search ledger", async t => {
    const directory = await temporary(t), searchId = randomUUID();
    const source = `import {createPriceResearchBudget} from './server/pricing/research-budget.ts';
        const b=createPriceResearchBudget({directory:process.env.PRICE_TEST_DIRECTORY});
        const r=await Promise.all(Array.from({length:40},()=>b.reserve('/cards/1',{searchId:process.env.PRICE_TEST_SEARCH})));
        console.log(JSON.stringify(r.length));`;
    const children = await Promise.all(Array.from({ length: 3 }, () => execute(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], {
        cwd: ROOT, env: { ...process.env, PRICE_TEST_DIRECTORY: directory, PRICE_TEST_SEARCH: searchId },
    })));
    assert.equal(children.reduce((sum, child) => sum + JSON.parse(child.stdout.trim()), 0), 120);
    assert.equal((await createPriceResearchBudget({ directory }).summary(searchId))?.used, 120);
});

for (const limit of [64, 128, 256]) test(`existing ${limit}-request searches retain every attempt across reopening and late settlement`, async t => {
    const directory = await temporary(t), searchId = randomUUID(), budget = createPriceResearchBudget({ directory });
    const completed = await budget.reserve("/cards/legacy-complete", { searchId });
    await completed.complete(Response.json({}, { headers: { "x-credits-charged": "3" } }), { data: [{}, {}] });
    const unresolved = await budget.reserve("/cards/legacy-unknown", { searchId }); await unresolved.unresolved();
    const pending = await budget.reserve("/cards/legacy-pending", { searchId });
    const file = fileFor(directory, searchId);
    const original = { version: 1, searchId, limit, attempts: JSON.parse(await fs.readFile(file, "utf8")).attempts };
    await fs.writeFile(file, JSON.stringify(original));
    const before = await fs.readFile(file, "utf8"), reopened = createPriceResearchBudget({ directory, now: () => Date.now() + 30 * 86400000 });
    assert.deepEqual(await reopened.summary(searchId), { searchId, limit: null, used: 3, remaining: null, completed: 1, pending: 1, unresolved: 1,
        reportedCredits: 3, unreportedCreditAttempts: 2, returnedRows: 2, unreportedRowAttempts: 2, provider: null });
    assert.equal(await fs.readFile(file, "utf8"), before, "reading a legacy ledger never migrates its limit or counters");
    await reopened.reserve("/cards/legacy-next", { searchId });
    const after = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(after.version, 2); assert.equal(after.limit, null); assert.equal(after.historicalLimit, limit); assert.equal(after.attempts.length, 4);
    assert.deepEqual(after.attempts.slice(0, 3), original.attempts, "new research must preserve every earlier accepted, pending and unknown attempt");
    await pending.complete(Response.json({}, { headers: { "x-credits-charged": "1" } }), { data: [] });
    const settled = await reopened.summary(searchId);
    assert.equal(settled?.limit, null); assert.equal(settled?.used, 4); assert.equal(settled?.remaining, null);
    assert.equal(settled?.completed, 2); assert.equal(settled?.reportedCredits, 4);
    const freshId = randomUUID();
    await reopened.reserve("/cards/new-search", { searchId: freshId });
    assert.equal((await reopened.summary(freshId))?.limit, null);
    assert.equal(JSON.parse(await fs.readFile(fileFor(directory, freshId), "utf8")).historicalLimit, null);
});

for (const limit of [64, 128, 256]) test(`a full legacy ${limit}-request ledger can append and preserves its historical limit`, async t => {
    const directory = await temporary(t), searchId = randomUUID(), budget = createPriceResearchBudget({ directory });
    await budget.reserve("/cards/legacy", { searchId });
    const file = fileFor(directory, searchId), sample = JSON.parse(await fs.readFile(file, "utf8")).attempts[0];
    const ledger = { version: 1, searchId, limit, attempts: Array.from({ length: limit }, () => ({ ...sample, id: randomUUID() })) };
    await fs.writeFile(file, JSON.stringify(ledger));
    const before = await fs.readFile(file, "utf8"), reopened = createPriceResearchBudget({ directory });
    const summary = await reopened.summary(searchId);
    assert.equal(summary?.limit, null); assert.equal(summary?.used, limit); assert.equal(summary?.remaining, null);
    await reopened.assertAvailable(searchId);
    assert.equal(await fs.readFile(file, "utf8"), before, "the policy applies without rewriting history during preflight");
    await reopened.reserve("/cards/one-more", { searchId });
    const upgraded = JSON.parse(await fs.readFile(file, "utf8"));
    assert.equal(upgraded.version, 2); assert.equal(upgraded.historicalLimit, limit);
    assert.deepEqual(upgraded.attempts.slice(0, limit), ledger.attempts);
    assert.equal((await reopened.summary(searchId))?.used, limit + 1);
    ledger.attempts.push({ ...ledger.attempts[0], id: randomUUID() });
    await fs.writeFile(file, JSON.stringify(ledger));
    await assert.rejects(reopened.summary(searchId), error => error instanceof PriceResearchBudgetError && error.reason === "STATE");
});

test("reported credit units, inferred rows and unknown attempts remain separate and completion is idempotent", async t => {
    const directory = await temporary(t), observedAt = "2023-11-14T22:13:20.000Z", budget = createPriceResearchBudget({ directory, now: () => Date.parse(observedAt) }), searchId = randomUUID();
    const one = await budget.reserve("/cards/1/listings/ebay?limit=20", { searchId, listingId: "v1|123456789012|0" });
    const response = Response.json({}, { headers: { "x-credits-charged": "5", "x-credits-limit": "20000", "x-credits-remaining": "19995", "x-credits-balance": "42", "x-credits-reset": "1200", "x-rate-limit": "60", "x-rate-remaining": "59", "x-rate-reset": "10" } });
    await one.complete(response, { data: [{}, {}, {}] }); await one.complete(response, { data: [{}, {}, {}] });
    await assert.rejects(one.complete(response, { data: [] }), error => error instanceof PriceResearchBudgetError && error.reason === "STATE");
    await one.unresolved();
    const zero = await budget.reserve("/cards/2", { searchId }); await zero.complete(Response.json({}, { status: 429, headers: { "x-credits-charged": "0" } }), { data: [] });
    const missing = await budget.reserve("/sets", { searchId }); await missing.complete(Response.json({}), { data: [{}, {}] });
    const pending = await budget.reserve("/cards/3", { searchId });
    const failed = await budget.reserve("/cards/4", { searchId }); await failed.unresolved(); await failed.unresolved();
    const summary = await budget.summary(searchId);
    assert.deepEqual(summary, { searchId, limit: null, used: 5, remaining: null, completed: 3, pending: 1, unresolved: 1,
        reportedCredits: 5, unreportedCreditAttempts: 3, returnedRows: 5, unreportedRowAttempts: 2,
        provider: { limit: 20000, remaining: 19995, balance: 42, resetSeconds: 1200, observedAt } });
    await failed.complete(Response.json({}, { headers: { "x-credits-charged": "1", "x-credits-remaining": "19999" } }), { id: 4, name: "metadata record" });
    assert.equal((await budget.summary(searchId))?.unresolved, 0, "a late known response can resolve an unknown attempt without buying another request");
    assert.equal((await budget.summary(searchId))?.provider?.remaining, 19999, "retain the actual latest observed value without projecting a balance");
    await pending.complete(Response.json({}), { data: { id: "one", number: "4/102" } });
    assert.equal((await budget.summary(searchId))?.returnedRows, 7);
});

test("provider observations follow durable completion once, retain their original clock/account, and cannot invalidate accepted responses", async t => {
    const directory = await temporary(t), searchId = randomUUID(), configuredKey = "offline-original-price-account";
    let at = Date.parse("2026-11-04T10:00:00.000Z");
    const observations: unknown[][] = [];
    const budget = createPriceResearchBudget({ directory, providerKey: configuredKey, now: () => at, observeProviderUsage: async (...args) => {
        const persisted = JSON.parse(await fs.readFile(fileFor(directory, searchId), "utf8"));
        assert.equal(persisted.attempts.at(-1).state, "COMPLETE", "monitoring must start after durable price accounting");
        observations.push(args);
        throw new Error("offline monitor write failure");
    } });
    const one = await budget.reserve("/cards/accepted", { searchId });
    const response = Response.json({}, { headers: { "x-credits-limit": "20000", "x-credits-remaining": "19990", "x-credits-reset": "60" } });
    await one.complete(response, { data: [] });
    at += 5 * 60_000;
    await one.complete(response, { data: [] });
    assert.deepEqual(observations, [["PKMNPRICES", configuredKey, { limit: 20000, remaining: 19990,
        observedAt: "2026-11-04T10:00:00.000Z", resetsAt: "2026-11-04T10:01:00.000Z" }]]);
    const summary = await budget.summary(searchId);
    assert.equal(summary?.completed, 1); assert.equal(summary?.used, 1);
    assert.equal(summary?.provider?.observedAt, "2026-11-04T10:00:00.000Z", "polling and reopening never refresh stale reset seconds");
    for (const headers of [
        { "x-credits-limit": "20000", "x-credits-remaining": "19990" },
        { "x-credits-limit": "20000", "x-credits-remaining": "20001", "x-credits-reset": "60" },
        { "x-credits-limit": "20000", "x-credits-remaining": "19990", "x-credits-reset": "0" },
    ]) {
        await (await budget.reserve("/cards/incomplete-headers", { searchId })).complete(Response.json({}, { headers }), { data: [] });
    }
    assert.equal(observations.length, 1, "missing or inconsistent daily-limit/reset headers cannot invent a provider observation");
    assert.equal((await budget.summary(searchId))?.completed, 4);
    assert.equal((await fs.readFile(fileFor(directory, searchId), "utf8")).includes(configuredKey), false);
});

test("ledger stores hashed request targets and safe numeric counters, never payloads, raw paths or credentials", async t => {
    const directory = await temporary(t), budget = createPriceResearchBudget({ directory }), searchId = randomUUID();
    const secretPath = "/cards/private-card/listings/ebay?key=PRIVATE-QUERY&name=PRIVATE-SELLER-TITLE";
    const reservation = await budget.reserve(secretPath, { searchId, listingId: "v1|123456789012|0" });
    await reservation.complete(Response.json({}, { headers: { "x-credits-charged": "2", "x-credits-remaining": "bad", "x-credits-limit": "Infinity", "x-credits-balance": "-1", "x-rate-reset": "1.5", authorization: "PRIVATE-AUTH", "set-cookie": "PRIVATE-COOKIE" } }),
        { data: [{ name: "PRIVATE-PAYLOAD", price: 999999 }] });
    const text = await fs.readFile(fileFor(directory, searchId), "utf8"), ledger = JSON.parse(text);
    assert.match(ledger.attempts[0].requestHash, /^[a-f0-9]{64}$/); assert.equal(ledger.attempts[0].endpoint, "SOLD_LISTINGS");
    assert.deepEqual(ledger.attempts[0].headers, { "x-credits-charged": 2 });
    for (const secret of ["PRIVATE", "private-card", "999999", "authorization", "set-cookie", "/cards/"]) assert.equal(text.includes(secret), false);
    const summary = await budget.summary(searchId); assert.equal(summary?.provider, null); assert.equal(summary?.reportedCredits, 2); assert.equal(summary?.returnedRows, 1);
});

test("last observed account headers follow completion order even at identical timestamps", async t => {
    const directory = await temporary(t), budget = createPriceResearchBudget({ directory, now: () => 1_700_000_000_000 }), searchId = randomUUID();
    const one = await budget.reserve("/cards/1", { searchId }), two = await budget.reserve("/cards/2", { searchId });
    await one.complete(Response.json({}, { headers: { "x-credits-remaining": "100" } }), { data: [] });
    await two.complete(Response.json({}, { headers: { "x-credits-remaining": "99" } }), { data: [] });
    assert.equal((await budget.summary(searchId))?.provider?.remaining, 99);
    await one.complete(Response.json({}, { headers: { "x-credits-remaining": "100" } }), { data: [] });
    assert.equal((await budget.summary(searchId))?.provider?.remaining, 99, "an idempotent reopen does not make an older response fresh");
});

test("invalid scopes, endpoints and corrupt/unreadable ledgers fail closed without reservations", async t => {
    const directory = await temporary(t), budget = createPriceResearchBudget({ directory }), searchId = randomUUID();
    for (const id of [undefined, "", "../search", "not-a-uuid", "x".repeat(81)]) await assert.rejects(budget.reserve("/cards", { searchId: id }), error => error instanceof PriceResearchBudgetError && error.reason === "SCOPE");
    for (const endpoint of ["https://example.com/private", "//example.com/private", "/cards\\private", "/cards\nprivate"]) await assert.rejects(budget.reserve(endpoint, { searchId }), error => error instanceof PriceResearchBudgetError && error.reason === "STATE");
    assert.deepEqual(await fs.readdir(directory), []);
    const base = { version: 1, searchId, limit: 256, attempts: [] };
    for (const value of ["{bad-json", JSON.stringify({ ...base, limit: 16 }), JSON.stringify({ ...base, searchId: randomUUID() }),
        JSON.stringify({ ...base, version: 2 }), JSON.stringify({ ...base, attempts: [{}] }), JSON.stringify({ ...base, unexpectedPayload: "kept" })]) {
        await fs.writeFile(fileFor(directory, searchId), value);
        await assert.rejects(budget.reserve("/cards/1", { searchId }), PriceResearchBudgetError);
        assert.equal(await fs.readFile(fileFor(directory, searchId), "utf8"), value);
    }
    const unreadable = randomUUID(); await fs.mkdir(fileFor(directory, unreadable));
    await assert.rejects(budget.assertAvailable(unreadable), error => error instanceof PriceResearchBudgetError && error.reason === "STORAGE");
});

test("cancelled work never reserves, accepted responses can still settle, and retained locks are not stolen", async t => {
    const directory = await temporary(t), budget = createPriceResearchBudget({ directory }), searchId = randomUUID();
    const controller = new AbortController(); controller.abort();
    await assert.rejects(budget.reserve("/cards/1", { searchId }, controller.signal), { name: "AbortError" });
    assert.equal((await budget.summary(searchId))?.used, 0);
    const live = new AbortController(), accepted = await budget.reserve("/cards/1", { searchId }, live.signal); live.abort();
    await accepted.complete(Response.json({}, { headers: { "x-credits-charged": "1" } }), { data: [] });
    assert.equal((await budget.summary(searchId))?.completed, 1);
    const lockedId = randomUUID(), lock = fileFor(directory, lockedId) + ".lock"; await fs.writeFile(lock, "retained-owner");
    const past = new Date(Date.now() - 86400000); await fs.utimes(lock, past, past);
    let clock = Date.now(); t.mock.method(Date, "now", () => clock += 10_001);
    await assert.rejects(budget.reserve("/cards/1", { searchId: lockedId }), error => error instanceof PriceResearchBudgetError && error.reason === "LOCK");
    assert.equal(await fs.readFile(lock, "utf8"), "retained-owner"); assert.equal((await budget.summary(lockedId))?.used, 0);
});

test("failed accounting writes authorize no transport and invalid response status cannot corrupt a reservation", async t => {
    const directory = await temporary(t), budget = createPriceResearchBudget({ directory }), searchId = randomUUID();
    const write = fs.writeFile;
    const mock = t.mock.method(fs, "writeFile", async (file, ...args) => {
        if (String(file).startsWith(directory) && String(file).endsWith(".tmp")) throw Object.assign(new Error("offline write failure"), { code: "EIO" });
        return write(file, ...args);
    });
    await assert.rejects(budget.reserve("/cards/1", { searchId }), error => error instanceof PriceResearchBudgetError && error.reason === "STORAGE");
    assert.equal((await budget.summary(searchId))?.used, 0);
    assert.deepEqual(await fs.readdir(directory), [], "an unsuccessful reservation leaves no leaked lock or partial ledger");
    mock.mock.restore();
    const pending = await budget.reserve("/cards/1", { searchId });
    await assert.rejects(pending.complete(Response.error(), {}), error => error instanceof PriceResearchBudgetError && error.reason === "STATE");
    assert.equal((await budget.summary(searchId))?.pending, 1);
    await pending.unresolved(); assert.equal((await budget.summary(searchId))?.unresolved, 1);
});

test("default API preserves scope/signal, fails closed without a key, and namespaces separate configured keys locally", async t => {
    const old = process.env.PKMNPRICES_API_KEY;
    t.after(() => { if (old === undefined) delete process.env.PKMNPRICES_API_KEY; else process.env.PKMNPRICES_API_KEY = old; });
    delete process.env.PKMNPRICES_API_KEY;
    assert.equal(await priceResearchSummary(), null);
    assert.throws(() => reservePriceRequest("/cards"), error => error instanceof PriceResearchBudgetError && error.reason === "SCOPE");
    const searchId = randomUUID();
    await withProviderContext({ searchId }, async () => {
        assert.throws(() => reservePriceRequest("/cards"), error => error instanceof PriceResearchBudgetError && error.reason === "ACCOUNT");
        process.env.PKMNPRICES_API_KEY = "offline-namespace-one";
        const cancelled = new AbortController(); cancelled.abort();
        await withPriceResearchSignal(cancelled.signal, async () => {
            assert.equal(getPriceResearchSignal(), cancelled.signal);
            assert.throws(() => reservePriceRequest("/cards"), { name: "AbortError" });
        });
        assert.equal(getPriceResearchSignal(), undefined);
        await assertPriceResearchAvailable(); assert.equal((await priceResearchSummary())?.used, 0);
        const request = await reservePriceRequest("/cards/1"); await request.unresolved();
        assert.equal((await priceResearchSummary())?.used, 1);
        process.env.PKMNPRICES_API_KEY = "offline-namespace-two";
        assert.equal((await priceResearchSummary())?.used, 0);
        process.env.PKMNPRICES_API_KEY = "offline-namespace-one";
        assert.equal((await priceResearchSummary())?.unresolved, 1);
    });
});

test("a scope's credit cap refuses any request that could take it past the cap, counting each pending request at its page size", async t => {
    const directory = await temporary(t), searchId = randomUUID(), budget = createPriceResearchBudget({ directory });
    const context = { searchId, creditCap: 61 };
    const card = await budget.reserve("/cards/12927?currency=usd", context);
    await card.complete(Response.json({}, { headers: { "x-credits-charged": "1" } }), { id: 12927, name: "Charizard" });
    // Two full pages of 20 fit; a page charged less than its size frees the difference.
    const first = await budget.reserve("/cards/12927/listings/ebay?limit=20", context);
    await first.complete(Response.json({}, { headers: { "x-credits-charged": "20" } }), { data: [] });
    const second = await budget.reserve("/cards/12927/listings/ebay?limit=20", context);
    await second.complete(Response.json({}, { headers: { "x-credits-charged": "12" } }), { data: [] });
    const third = await budget.reserve("/cards/12927/listings/ebay?limit=20", context);
    await assert.rejects(budget.reserve("/cards/12927/listings/ebay?limit=20", context), (error: PriceResearchBudgetError) => error.reason === "LIMIT");
    await third.complete(Response.json({}, { headers: { "x-credits-charged": "20" } }), { data: [] });
    await assert.rejects(budget.reserve("/cards/12927/prices/history?limit=30", context), (error: PriceResearchBudgetError) => error.reason === "LIMIT");
    // 53 spent: a single record (1 credit) still fits, a default catalog page (50) never would.
    await budget.reserve("/cards/1", context);
    await assert.rejects(budget.reserve("/cards?name=x", context), (error: PriceResearchBudgetError) => error.reason === "LIMIT");
});

test("a request's most credits is its page size", () => {
    assert.equal(worstCaseCredits("/cards/1?currency=usd"), 1);
    assert.equal(worstCaseCredits("/cards?name=x"), 50);
    assert.equal(worstCaseCredits("/cards?name=x&per_page=8"), 8);
    assert.equal(worstCaseCredits("/cards?name=x&limit=100"), 50, "limit is not a catalog parameter");
    assert.equal(worstCaseCredits("/cards/1/listings/ebay?limit=50"), 20);
    assert.equal(worstCaseCredits("/cards/1/prices/history?period=180d"), 30);
    assert.equal(worstCaseCredits("/cards/1/sales/volume?limit=181"), 181);
});

test("the cap keeps a billed response's reserved worst case when its charge can't be read, and counts throttled responses as free", async t => {
    const directory = await temporary(t), searchId = randomUUID(), budget = createPriceResearchBudget({ directory });
    const context = { searchId, creditCap: 45 };
    // No charge header and a shape with no rows to count: it may have cost its whole page of 20.
    const odd = await budget.reserve("/cards/1/listings/ebay?limit=20", context);
    await odd.complete(Response.json({}), { unexpected: true });
    // A 429 is never billed.
    const throttled = await budget.reserve("/cards/1/listings/ebay?limit=20", context);
    await throttled.complete(Response.json({ error: { limit_type: "per_minute" } }, { status: 429 }), { error: {} });
    const second = await budget.reserve("/cards/1/listings/ebay?limit=20", context);
    await second.complete(Response.json({}, { headers: { "x-credits-charged": "20" } }), { data: [] });
    await assert.rejects(budget.reserve("/cards/1/listings/ebay?limit=20", context), (error: PriceResearchBudgetError) => error.reason === "LIMIT");
});

test("every charge is saved and logged with the feature it was for, and the outermost scope names it", async t => {
    const directory = await temporary(t), searchId = randomUUID(), logged: Record<string, unknown>[] = [];
    const budget = createPriceResearchBudget({ directory, logUse: use => { logged.push(use); } });
    const answer = () => new Response("{}", { headers: { "x-credits-charged": "20", "x-credits-remaining": "900", "x-credits-balance": "5" } });
    await withProviderContext({ searchId, feature: "flip" }, () => withProviderContext({ feature: "check-value" }, async () =>
        (await budget.reserve("/cards/1/listings/ebay?limit=20", getBudgetContext())).complete(answer(), { data: Array(20).fill({}) })));
    const [saved] = JSON.parse(await fs.readFile(fileFor(directory, searchId), "utf8")).attempts;
    assert.equal(saved.feature, "flip");
    assert.equal(saved.script, scriptName(), "a run that isn't the app keeps its own name");
    assert.deepEqual(logged.map(({ feature, searchId, endpoint, credits, rows, remaining, balance }) => ({ feature, searchId, endpoint, credits, rows, remaining, balance })),
        [{ feature: "flip", searchId, endpoint: "SOLD_LISTINGS", credits: 20, rows: 20, remaining: 900, balance: 5 }]);
    assert.equal((await createPriceResearchBudget({ directory }).summary(searchId))?.reportedCredits, 20, "the record still reads back");
    const unnamed = randomUUID();
    await budget.reserve("/cards/1", { searchId: unnamed });
    assert.equal(JSON.parse(await fs.readFile(fileFor(directory, unnamed), "utf8")).attempts[0].feature, "other");
});

test("records from before features were saved still read, and only scripts are named", async t => {
    const directory = await temporary(t), searchId = randomUUID(), budget = createPriceResearchBudget({ directory });
    await budget.reserve("/cards/1", { searchId });
    const file = fileFor(directory, searchId), ledger = JSON.parse(await fs.readFile(file, "utf8"));
    delete ledger.attempts[0].feature; delete ledger.attempts[0].script;
    await fs.writeFile(file, JSON.stringify(ledger));
    assert.equal((await budget.summary(searchId))?.used, 1);
    for (const entry of ["/app/scripts/start.mjs", "/app/server/app.ts", "/app/scripts/search.mjs"]) assert.equal(scriptName(entry), undefined);
    assert.equal(scriptName("/tmp/ask gap.ts"), "ask-gap");
});

test("a lookup held to today's allowance stops before prepaid credits, and one that isn't goes on", async t => {
    const directory = await temporary(t);
    let left: number | null = DAILY_MARGIN + 20;
    const budget = createPriceResearchBudget({ directory, creditsLeft: async () => left }), page = "/cards/1/listings/ebay?limit=20";
    const lookup = () => ({ searchId: randomUUID(), dailyCreditsOnly: true });
    await budget.reserve(page, lookup());
    left = DAILY_MARGIN + 19;
    await assert.rejects(budget.reserve(page, lookup()), (error: any) => error.kind === "CREDITS");
    await budget.reserve(page, { searchId: randomUUID() });
    // Right after the daily reset nothing has been counted yet.
    left = null;
    await budget.reserve(page, lookup());
});
