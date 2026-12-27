import "../fixtures/isolated-data.ts";
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHash } from "node:crypto";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { createSearchBrowseBudget, EBAY_SEARCH_CALL_CAP, EbaySearchCapError, searchCapReached } from "../../server/ebay/search-budget.ts";
import { EbayBudgetError } from "../../server/ebay/daily-budget.ts";
import { ROOT } from "../../server/lib/paths.ts";

async function temporary(t: TestContext) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "pokemon-search-quota-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    return directory;
}
const execute = promisify(execFile);
const fileFor = (directory: string, id: string) => path.join(directory, `${createHash("sha256").update(id).digest("hex")}.json`);
const usage = (searchId: string, used: number) =>
    ({ searchId, used, limit: EBAY_SEARCH_CALL_CAP, remaining: Math.max(0, EBAY_SEARCH_CALL_CAP - used) });

test("a slow reservation for one search does not block another search's ledger", async t => {
    const directory = await temporary(t), budget = createSearchBrowseBudget({ directory });
    let entered!: () => void, release!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    const held = new Promise<void>(resolve => { release = resolve; });
    const first = budget.reserve("one", async () => { entered(); await held; });
    await started;
    let secondFinished = false;
    const second = budget.reserve("two", async () => {}).then(() => { secondFinished = true; });
    try {
        for (let i = 0; i < 500 && !secondFinished; i++) await new Promise(resolve => setTimeout(resolve, 10));
        assert.equal(secondFinished, true, "unrelated searches do not share the local search lock");
    } finally { release(); await Promise.all([first, second]); }
});

test("[critical:ebay] parallel instances never let one search exceed 30 eBay calls", async t => {
    const directory = await temporary(t), a = createSearchBrowseBudget({ directory }), b = createSearchBrowseBudget({ directory });
    const requests = EBAY_SEARCH_CALL_CAP + 14;
    let daily = 0;
    const results = await Promise.allSettled(Array.from({ length: requests }, (_, n) => (n % 2 ? a : b).reserve("search-one", async () => { daily++; })));
    const refused = results.filter(result => result.status === "rejected");
    assert.equal(daily, 30, "exactly 30 calls were let through to eBay");
    assert.equal(refused.length, requests - EBAY_SEARCH_CALL_CAP);
    for (const result of refused) {
        const error = (result as PromiseRejectedResult).reason;
        assert.ok(error instanceof EbaySearchCapError && searchCapReached(error), "every refusal is the search cap");
        assert.match(error.message, /limit of 30 eBay calls/);
    }
    assert.deepEqual(await createSearchBrowseBudget({ directory }).status("search-one"), usage("search-one", EBAY_SEARCH_CALL_CAP));
    await a.reserve("search-two", async () => { daily++; });
    assert.deepEqual(await a.status("search-two"), usage("search-two", 1), "another search has its own 30");
    assert.equal(daily, EBAY_SEARCH_CALL_CAP + 1);
});

test("separate processes append to the same search's request count using its original ID", async t => {
    const directory = await temporary(t);
    const source = `import {createSearchBrowseBudget} from './server/ebay/search-budget.ts';
        const budget=createSearchBrowseBudget({directory:process.env.SEARCH_TEST_DIRECTORY});
        await Promise.allSettled(Array.from({length:20},()=>budget.reserve('shared-search',async()=>{})));`;
    await Promise.all(Array.from({ length: 3 }, () => execute(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], {
        cwd: ROOT, env: { ...process.env, SEARCH_TEST_DIRECTORY: directory },
    })));
    // 60 attempts from three processes: the cap holds across processes too.
    assert.deepEqual(await createSearchBrowseBudget({ directory }).status("shared-search"), usage("shared-search", EBAY_SEARCH_CALL_CAP));
});

test("older search records keep their counts: one under 30 may finish, one at or over 30 is refused untouched", async t => {
    const directory = await temporary(t), budget = createSearchBrowseBudget({ directory });
    let daily = 0;
    const reopened = createSearchBrowseBudget({ directory });
    const searchId = "legacy-25", legacy = JSON.stringify({ version: 1, searchId, limit: 25, used: 25 }), file = fileFor(directory, searchId);
    await fs.writeFile(file, legacy);
    assert.deepEqual(await budget.status(searchId), usage(searchId, 25));
    await assert.rejects(budget.reserve(searchId, async () => { throw new EbayBudgetError("Daily reserve", "QUOTA"); }),
        { code: "EBAY_DAILY_BUDGET" });
    assert.equal(await fs.readFile(file, "utf8"), legacy, "reading or rejecting a request leaves legacy evidence byte-for-byte");
    for (let n = 0; n < 5; n++) await (n % 2 ? reopened : budget).reserve(searchId, async () => { daily++; });
    assert.deepEqual(JSON.parse(await fs.readFile(file, "utf8")), { version: 3, searchId, used: 30 });
    await assert.rejects(reopened.reserve(searchId, async () => { daily++; }), EbaySearchCapError);
    for (const [version, used] of [[1, 50], [1, 100], [2, 617], [3, 30]]) {
        const id = `legacy-${version}-${used}`, old = JSON.stringify(version === 3 ? { version, searchId: id, used }
            : { version, searchId: id, limit: version === 1 ? used : null, ...(version === 2 && { policy: "daily-reserve", historicalLimit: null }), used });
        await fs.writeFile(fileFor(directory, id), old);
        assert.deepEqual(await budget.status(id), usage(id, used));
        await assert.rejects(budget.reserve(id, async () => { daily++; }), EbaySearchCapError);
        assert.equal(await fs.readFile(fileFor(directory, id), "utf8"), old, "a refused search's record is untouched");
    }
    assert.equal(daily, 5);
});

test("invalid or corrupt search accounting and cancellation fail closed before daily reservations", async t => {
    const directory = await temporary(t), budget = createSearchBrowseBudget({ directory }); let daily = 0;
    for (const id of [undefined, "", "../other", "x".repeat(81)]) {
        assert.throws(() => budget.reserve(id, async () => { daily++; }), /valid search ID/);
    }
    for (const value of ["{broken", "null", JSON.stringify({ version: 4, searchId: "corrupt", used: 0 }),
        JSON.stringify({ version: 3, searchId: "corrupt", used: -1 }), JSON.stringify({ version: 3, searchId: "corrupt", used: 1.5 }),
        JSON.stringify({ version: 3, searchId: "corrupt", used: "2" }), JSON.stringify({ version: 3, searchId: "other-search", used: 0 }),
        JSON.stringify({ version: 1, searchId: "corrupt", limit: 25 })]) {
        await fs.writeFile(fileFor(directory, "corrupt"), value);
        await assert.rejects(budget.reserve("corrupt", async () => { daily++; }), /accounting/);
    }
    const stopped = new AbortController(); stopped.abort();
    await assert.rejects(budget.reserve("stopped", async () => { daily++; }, stopped.signal), { name: "AbortError" });
    await fs.mkdir(fileFor(directory, "unreadable"));
    await assert.rejects(budget.reserve("unreadable", async () => { daily++; }), /accounting could not be read/);
    await assert.rejects(budget.reserve("daily-denied", async () => { throw new EbayBudgetError("daily denied"); }), /daily denied/);
    assert.equal((await budget.status("daily-denied"))?.used, 0);
    assert.equal(daily, 0);
});

test("a retained lease is never stolen to refill a blocked search", async t => {
    const directory = await temporary(t), file = fileFor(directory, "locked");
    await fs.writeFile(`${file}.lock`, "retained-owner");
    const past = new Date(Date.now() - 86400000); await fs.utimes(`${file}.lock`, past, past);
    let clock = Date.now(); t.mock.method(Date, "now", () => clock += 10001);
    await assert.rejects(createSearchBrowseBudget({ directory }).reserve("locked", async () => assert.fail("no daily reservation")), /locked.*keep its budget ledger/);
    assert.equal(await fs.readFile(`${file}.lock`, "utf8"), "retained-owner");
});

test("actual mocked transport counts nested Browse calls by search, reuses caches and ignores the obsolete global expiry", async t => {
    const directory = await temporary(t);
    const source = `
        import assert from 'node:assert/strict';
        import fs from 'node:fs/promises';
        import path from 'node:path';
        import {ebayGet} from './server/ebay/api.ts';
        import {ebayUsage} from './server/ebay/usage.ts';
        import {getListingDetails} from './server/ebay/listings.ts';
        import {withProviderContext} from './server/lib/provider-context.ts';
        import {EBAY_SEARCH_CALL_CAP} from './server/ebay/search-budget.ts';
        const oldFile=path.join(process.env.POKEMON_FLIPPER_DATA_DIR,'ebay-development-budget.json');
        const oldLedger={version:1,expiresAt:'2020-01-01T00:00:00.000Z',limit:25,used:23,requireRenewal:true};
        await fs.writeFile(oldFile,JSON.stringify(oldLedger));
        let browse=0,oauth=0,analytics=0,nearReserve=false;
        globalThis.fetch=async(url)=>{
            const address=String(url);
            if(address.includes('oauth2/token')){oauth++;return Response.json({access_token:'offline',expires_in:3600});}
            if(address.includes('rate_limit')){analytics++;return Response.json({rateLimits:[{apiName:'Browse',resources:[{name:'buy.browse',rates:[{count:nearReserve?17999:0,limit:20000,remaining:nearReserve?2001:20000,reset:new Date(Date.now()+3600000).toISOString()}]}]}]});}
            assert.ok(address.startsWith('https://api.ebay.com/buy/browse/'));browse++;
            return Response.json({itemId:'offline-search-cache',title:'Pokemon card',buyingOptions:['FIXED_PRICE'],price:{value:'10',currency:'USD'},shippingOptions:[{shippingCost:{value:'0',currency:'USD'}}]});
        };
        await assert.rejects(ebayGet('/buy/browse/v1/item/no-scope'),/valid search ID/);
        assert.equal(oauth,0,'missing IDs must fail before even OAuth');
        await ebayUsage({fresh:true});
        await withProviderContext({searchId:'search-one'},async()=>{
            await getListingDetails('offline-search-cache');
            await getListingDetails('offline-search-cache');
            await withProviderContext({listingId:'nested'},async()=>{
                for(let i=0;i<EBAY_SEARCH_CALL_CAP-1;i++)await ebayGet('/buy/browse/v1/item/nested-'+i);
            });
            const before=browse;
            await assert.rejects(ebayGet('/buy/browse/v1/item/thirty-first'),/limit of 30 eBay calls/);
            await assert.rejects(ebayGet('/buy/browse/v1/item_summary/search?q=more',{keepReserve:true}),/limit of 30 eBay calls/);
            assert.equal(browse,before,'a call past the cap never reaches eBay');
            const usage=await ebayUsage();assert.equal(usage.used,EBAY_SEARCH_CALL_CAP);
            assert.deepEqual(usage.searchBudget,{searchId:'search-one',limit:EBAY_SEARCH_CALL_CAP,used:EBAY_SEARCH_CALL_CAP,remaining:0});
            assert.equal((await getListingDetails('offline-search-cache')).id,'offline-search-cache','saved details still open at the cap');
        });
        await withProviderContext({searchId:'search-two'},async()=>{
            await ebayGet('/buy/browse/v1/item/new-search');
            const usage=await ebayUsage();assert.equal(usage.used,EBAY_SEARCH_CALL_CAP+1);assert.equal(usage.searchBudget.used,1);
        });
        await withProviderContext({searchId:'search-four'},async()=>{
            nearReserve=true;
            await ebayUsage({fresh:true});
            await ebayGet('/buy/browse/v1/item/final-above-reserve');
            await assert.rejects(ebayGet('/buy/browse/v1/item/reserve-blocked'),{code:'EBAY_DAILY_BUDGET'});
            const usage=await ebayUsage();assert.equal(usage.remaining,2000);assert.equal(usage.braking,true);
            assert.equal(usage.searchBudget.used,1);
        });
        await withProviderContext({searchId:'search-three'},()=>assert.rejects(
            ebayGet('/buy/browse/v1/item/still-blocked',{keepReserve:true}),{code:'EBAY_DAILY_BUDGET'}));
        assert.deepEqual(JSON.parse(await fs.readFile(oldFile,'utf8')),oldLedger,'historical counts must stay untouched');
        assert.deepEqual({browse,oauth,analytics},{browse:EBAY_SEARCH_CALL_CAP+2,oauth:1,analytics:2});
        console.log(JSON.stringify({browse,oauth,analytics}));
    `;
    const output = await execute(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], {
        cwd: ROOT, env: { ...process.env, POKEMON_FLIPPER_DATA_DIR: directory, POKEMON_FLIPPER_STORAGE: "file", EBAY_CLIENT_ID: `offline-search-${path.basename(directory)}`, EBAY_CLIENT_SECRET: "offline-test-secret" },
    });
    assert.deepEqual(JSON.parse(output.stdout.trim()), { browse: EBAY_SEARCH_CALL_CAP + 2, oauth: 1, analytics: 2 });
});

test("two automatic grading-watch scans consume the same persisted Browse allowance", async () => {
    const { randomUUID } = await import("node:crypto");
    const { withProviderContext } = await import("../../server/lib/provider-context.ts");
    const { reserveSearchBrowseRequest, browseSearchAllowance } = await import("../../server/ebay/search-budget.ts");
    const owner = randomUUID(), ids = [randomUUID(), randomUUID()];
    for (const searchId of ids) await withProviderContext({ searchId, watchBudgetId: owner }, () =>
        reserveSearchBrowseRequest(async () => {}));
    const ownerBudget = await withProviderContext({ searchId: owner }, browseSearchAllowance);
    assert.equal(ownerBudget?.used, 2);
    for (const searchId of ids) assert.equal((await withProviderContext({ searchId }, browseSearchAllowance))?.used, 0);
});

test("[critical:recovery] parallel quote workers share fourteen durable slots and preserve final checks", async t => {
    const directory = await temporary(t);
    const open = () => createSearchBrowseBudget({ directory });
    const workers = [open(), open()];
    let calls = 0;
    const daily = async () => { calls++; };
    const results = await Promise.allSettled(Array.from({ length: 22 }, (_, n) =>
        workers[n % 2].reserve("raw", daily, undefined, { recoveryId: String(n) })));
    assert.equal(results.filter(r => r.status === "fulfilled").length, 20);
    assert.equal(calls, 20);
    await assert.rejects(open().reserve("raw", daily, undefined, { recoveryId: "new" }), EbayBudgetError);
    for (let n = 20; n < 30; n++) await workers[0].reserve("raw", daily);
    await assert.rejects(open().reserve("raw", daily), EbaySearchCapError);
    assert.equal(calls, 30);
    await open().reserve("next", daily, undefined, { recoveryId: "same" });
    await assert.rejects(open().reserve("next", daily, undefined, { recoveryId: "same" }), EbayBudgetError);
    assert.equal(calls, 31);
    for (let n = 1; n < 24; n++) await workers[0].reserve("next", daily);
    await assert.rejects(open().reserve("next", daily, undefined, { recoveryId: "different" }), EbayBudgetError);
    assert.deepEqual(await open().status("next"), usage("next", 24));
});

test("a graded quote never spends the calls its picks still need for the final price check", async t => {
    const budget = createSearchBrowseBudget({ directory: await temporary(t) }), daily = async () => {};
    for (let n = 0; n < EBAY_SEARCH_CALL_CAP - 3; n++) await budget.reserve("graded", daily, undefined, { heldCalls: 3 });
    // The search ends the same way it does at the full cap: with what it has.
    await assert.rejects(budget.reserve("graded", daily, undefined, { heldCalls: 3 }), EbaySearchCapError);
    for (let n = 0; n < 3; n++) await budget.reserve("graded", daily);
    await assert.rejects(budget.reserve("graded", daily), EbaySearchCapError);
});

test("[critical:verification] parallel optional raw verification leaves ten calls for finalists and replacements", async t => {
    const directory = await temporary(t);
    const a = createSearchBrowseBudget({ directory }), b = createSearchBrowseBudget({ directory });
    let daily = 0;
    const reserve = async () => { daily++; };
    for (let n = 0; n < 19; n++) await a.reserve("raw", reserve);
    const attempts = await Promise.allSettled([a, b, a, b].map(budget =>
        budget.reserve("raw", reserve, undefined, { rawVerification: true })));
    assert.equal(attempts.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(daily, 20);
    for (let n = 0; n < 10; n++) await b.reserve("raw", reserve);
    await assert.rejects(a.reserve("raw", reserve), EbaySearchCapError);
    assert.equal(daily, 30);
});

test("delivery lookups leave eight calls: five shown copies read live, and three that take a lost one's place", async t => {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "lookup-calls-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const budget = createSearchBrowseBudget({ directory }), daily = async () => {};
    // Scyther 10/64, December 27: six result pages, then lookups until only six calls were left. The seventh final read was refused.
    for (let page = 0; page < 6; page++) await budget.reserve("crowded", daily);
    let lookups = 0;
    try { for (; ; lookups++) await budget.reserve("crowded", daily, undefined, { recoveryId: String(lookups) }); } catch { /* No lookups left. */ }
    assert.equal(lookups, 16);
    for (let read = 0; read < 8; read++) await budget.reserve("crowded", daily);
    await assert.rejects(budget.reserve("crowded", daily), EbaySearchCapError);
});
