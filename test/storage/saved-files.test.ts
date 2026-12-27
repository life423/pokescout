import "../fixtures/isolated-data.ts";
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import path from "node:path";
import { readCache, writeCache, writeRecentCache } from "../../server/lib/cache.ts";
import { CACHE_KINDS, DATA_FILES } from "../../server/storage/saved-files.ts";

const root = path.resolve(import.meta.dirname, "..", "..", "server");
async function sources() {
    const names = (await fs.readdir(root, { recursive: true })).filter(name => name.endsWith(".ts") && !name.endsWith("saved-files.ts"));
    return Promise.all(names.map(async name => ({ name, text: await fs.readFile(path.join(root, name), "utf8") })));
}

test("no new kind of saved answer reaches hosted storage unless it is listed with a reason", async () => {
    await assert.rejects(writeCache("brand-new-kind:v1:1", {}), /brand-new-kind.*saved-files/);
    await assert.rejects(writeRecentCache("brand-new-kind:v1:1", {}), /brand-new-kind/);
    await writeCache("tcgdex:card-names:v1:test", { ok: true });
    assert.deepEqual(await readCache("tcgdex:card-names:v1:test", 1), { ok: true });
});

test("every folder and AI answer named in the code is on the list", async () => {
    let folders = 0, answers = 0;
    for (const { name, text } of await sources()) {
        for (const [, first] of text.matchAll(/path\.join\(DATA_DIR,\s*"([^"]+)"/g)) {
            folders++;
            assert.ok(Object.hasOwn(DATA_FILES, first), `${name} uses "${first}", which isn't in saved-files.ts`);
        }
        for (const [, kind] of text.matchAll(/"([a-z][a-z-]+):v\d+"/g)) {
            answers++;
            assert.ok(Object.hasOwn(CACHE_KINDS, kind), `${name} saves "${kind}", which isn't in saved-files.ts`);
        }
    }
    assert.ok(folders > 20 && answers > 8, "the search above still finds them");
});
