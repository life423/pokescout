import "../fixtures/isolated-data.ts";
import test, { type TestContext } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createCacheStore } from "../../server/lib/cache.ts";
import { drainSharedWork } from "../../server/lib/shared-work.ts";
import { sellerPrivacy } from "../../server/ebay/seller-privacy.ts";

const WEEK = 7 * 24 * 3600_000;
async function fixture(t: TestContext) {
    const directory = await fs.mkdtemp(path.join(os.tmpdir(), "recent-cache-"));
    t.after(async () => { await drainSharedWork(); await fs.rm(directory, { recursive: true, force: true }); });
    const clock = { at: Date.now() };
    const open = () => createCacheStore({ directory, now: () => clock.at, backend: () => "file" });
    return { directory, clock, open, store: open() };
}

test("a record saved in the background is readable at once, and by another process once saved", async t => {
    const { store, open } = await fixture(t);
    assert.equal(await store.readRecent("review", 12), null);
    await store.writeRecent("review", { step: 1 });
    await store.writeRecent("review", { step: 2 });
    assert.deepEqual(await store.readRecent("review", 12), { step: 2 });
    assert.equal((await drainSharedWork()).complete, true);
    assert.deepEqual(await open().read("review", 12), { step: 2 }, "saves of one record keep their order");
});

test("each reader gets its own copy, and age still counts", async t => {
    const { store, clock } = await fixture(t);
    const mine = { photos: ["a"] };
    await store.writeRecent("review", mine);
    mine.photos.push("changed later");
    const first = await store.readRecent("review", 12);
    first.photos.push("b");
    assert.deepEqual(await store.readRecent("review", 12), { photos: ["a"] });
    clock.at += 13 * 3600_000;
    assert.equal(await store.readRecent("review", 12), null);
});

test("a failed save is forgotten and logged, never thrown", async t => {
    const { store, directory } = await fixture(t);
    const logged = t.mock.method(console, "error", () => {});
    await fs.rm(directory, { recursive: true }); await fs.writeFile(directory, "in the way");
    await store.writeRecent("review", { step: 1 });
    await drainSharedWork();
    assert.equal(logged.mock.callCount(), 1);
    // With a file where the folder was, Linux refuses the read and Windows finds nothing. Neither serves the copy that wasn't saved.
    assert.equal(await store.readRecent("review", 12).catch((error: Error) => { assert.match(error.message, /could not be read/); return null; }), null);
});

test("keeping a record at hand never keeps a seller longer, or past a deletion notice", async t => {
    const { store, directory, clock, open } = await fixture(t);
    const privacy = sellerPrivacy(directory, () => clock.at), end = clock.at + WEEK;
    await store.write("page", { seller: { username: "ExampleSeller", feedbackScore: 5 } });
    clock.at += WEEK / 2;
    const saved = await open().read("page", Infinity);
    await store.writeRecent("review", { listing: saved });
    // Read back from memory and saved again: still due a week after the first save.
    await store.writeRecent("review", await store.readRecent("review", Infinity));
    await drainSharedWork();
    const files = await Promise.all((await fs.readdir(directory)).filter(name => name.endsWith(".json")).map(async name => JSON.parse(await fs.readFile(path.join(directory, name), "utf8"))));
    assert.equal(files.find(file => file.key === "review").sellerExpiresAt, end);
    assert.match(JSON.stringify(await store.readRecent("review", Infinity)), /ExampleSeller/);
    await privacy.accept("notice", { username: "ExampleSeller", userId: "id", eiasToken: "token" });
    assert.doesNotMatch(JSON.stringify(await store.readRecent("review", Infinity)), /ExampleSeller/);
});
