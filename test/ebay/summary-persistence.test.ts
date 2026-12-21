import "../fixtures/isolated-data.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import { ROOT } from "../../server/lib/paths.ts";
import { withProviderContext } from "../../server/lib/provider-context.ts";
import { rememberSearchSummaries, searchSummaryDetails } from "../../server/ebay/listings.ts";
import { readCache } from "../../server/lib/cache.ts";

test("Pichu page three survives one missing shared path and preserves earlier pages without a Browse retry", async t => {
    const searchId = "pichu-shared-volume";
    const item = (n: number) => ({ itemId: "v1|12345678901" + n + "|0", title: "Neo Genesis Pichu",
        itemWebUrl: "https://www.ebay.com/itm/12345678901" + n, buyingOptions: ["FIXED_PRICE"],
        image: { imageUrl: "https://i.ebayimg.com/images/g/test/s-l1600.jpg" }, price: { value: "12.00", currency: "USD" } });
    await withProviderContext({ searchId }, async () => {
        await rememberSearchSummaries([item(1)]);
        await rememberSearchSummaries([item(2)]);
        const rename = fs.rename;
        let missing = 1;
        t.mock.method(fs, "rename", async (from: string, to: string) => {
            if (missing > 0) {
                missing--;
                throw Object.assign(new Error("Shared path missing"), { code: "ENOENT", syscall: "rename" });
            }
            return rename(from, to);
        });
        await rememberSearchSummaries([item(3)]);
        const read = () => readCache<Record<string, unknown>>("raw-search-summaries:v1:" + searchId, 1);
        assert.deepEqual(Object.keys((await read())!).sort(), [1, 2, 3].map(n => item(n).itemId));
        assert.equal((await searchSummaryDetails(item(3).itemId))?.price, 12);
        missing = 3;
        await assert.rejects(rememberSearchSummaries([item(4)]), { code: "ENOENT" });
        assert.equal(missing, 1, "persistent failure stops after one local retry");
        assert.equal(await searchSummaryDetails(item(4).itemId), null);
        assert.equal(Object.keys((await read())!).length, 3);
        missing = 0;
        const writeFile = fs.writeFile;
        let failLease = true;
        t.mock.method(fs, "writeFile", async (...args: Parameters<typeof writeFile>) => {
            if (failLease && String(args[0]).endsWith(".lock")) {
                failLease = false;
                throw Object.assign(new Error("Missing lease path"), { code: "ENOENT", syscall: "open" });
            }
            return writeFile(...args);
        });
        await Promise.all([4, 5].map(n => rememberSearchSummaries([item(n)])));
        assert.equal(failLease, false);
        assert.equal(Object.keys((await read())!).length, 5);
    });
});

test("held search pages survive a process restart without crossing search scopes", async t => {
    const directory = await fs.mkdtemp(path.join(isolatedDataDir, "summary-processes-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const env = { ...process.env, POKEMON_FLIPPER_DATA_DIR: directory, POKEMON_FLIPPER_STORAGE: "file" };
    const source = `const { withProviderContext } = await import('./server/lib/provider-context.ts');
        const { rememberSearchSummaries, searchSummaryDetails } = await import('./server/ebay/listings.ts');
        const id = 'v1|123456789012|0', item = { itemId:id, title:'Fixture card', itemWebUrl:'https://www.ebay.com/itm/123456789012',
            image:{imageUrl:'https://i.ebayimg.com/images/g/test/s-l1600.jpg'}, price:{value:'12.00',currency:'USD'}, buyingOptions:['FIXED_PRICE'] };
        if (process.env.SUMMARY_WRITE) await withProviderContext({searchId:'search-one'},()=>rememberSearchSummaries([item]));
        else { const a = await withProviderContext({searchId:'search-one'},()=>searchSummaryDetails(id));
            const b = await withProviderContext({searchId:'search-two'},()=>searchSummaryDetails(id));
            console.log(JSON.stringify({price:a?.price, timestamp:a?.retrievedAt, other:b})); }`;
    const run = promisify(execFile);
    await run(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], { cwd: ROOT, env: { ...env, SUMMARY_WRITE: "1" } });
    const read = await run(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], { cwd: ROOT, env });
    const result = JSON.parse(read.stdout.trim());
    assert.equal(result.price, 12);
    assert.ok(Number.isFinite(Date.parse(result.timestamp)));
    assert.equal(result.other, null);
});

test("a raw search's admitted inventory survives a process restart", async t => {
    const directory = await fs.mkdtemp(path.join(isolatedDataDir, "inventory-processes-"));
    t.after(() => fs.rm(directory, { recursive: true, force: true }));
    const env = { ...process.env, POKEMON_FLIPPER_DATA_DIR: directory, POKEMON_FLIPPER_STORAGE: "file" };
    const source = `const {saveSearchWorkPlan, saveSearchInventory, loadSearchInventory} = await import('./server/search/search-work-plan.ts');
        const searchId='2a3e726a-0323-442a-bd36-e57d5bed6015', id='v1|123456789012|0', criteria={name:'Fixture card',grader:'raw'};
        if(process.env.INVENTORY_WRITE) {const data={searchId,verified:[],candidates:[{id}],identityCandidateIds:[id]};
            await saveSearchWorkPlan(data,criteria);await saveSearchInventory(data);}
        else {const result=await loadSearchInventory(searchId);console.log(JSON.stringify({ids:result.data.identityCandidateIds,grader:result.criteria.grader}));}`;
    const run = promisify(execFile);
    await run(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], { cwd: ROOT, env: { ...env, INVENTORY_WRITE: "1" } });
    const read = await run(process.execPath, ["--import", "tsx", "--input-type=module", "--eval", source], { cwd: ROOT, env });
    assert.deepEqual(JSON.parse(read.stdout.trim()), { ids: ["v1|123456789012|0"], grader: "raw" });
});
