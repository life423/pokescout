import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { archivePage, encodeHistory, historyLines, purgeHistory, startHistoryArchive, type HistoryRow } from "../../server/db/history.ts";
import { storageAccount } from "../../server/storage/private-files.ts";

const row = (n: number, seller: string | null = null): HistoryRow => ({ row_key: String(n).repeat(64), recorded_at: `2026-12-2${n}T10:00:00.123`, search_id: "s", item_id: "i", seller_key: seller, payload: '{"cost":0.10,\r\n"note":"a\\nb"}' });
function memory(change?: (bytes: Buffer) => Buffer) {
    const saved = new Map<string, Buffer>();
    let count = 0;
    const versions = new Map<string, string>();
    return { saved, versions,
        get: async (path: string) => saved.has(path) ? { bytes: saved.get(path)!, version: versions.get(path) ?? "0" } : null,
        put: async (path: string, bytes: Buffer, _type: string, version: string | null) => {
            if (version !== (saved.has(path) ? versions.get(path) ?? "0" : null)) throw Error("Private file storage answered 412.");
            saved.set(path, change?.(bytes) ?? bytes); versions.set(path, String(++count));
        } };
}
/** Records the statements a page would run, without a database. */
function pool(rows: unknown[]) {
    const queries: string[] = [];
    return { queries, request() { const request = { input: () => request, query: async (text: string) => { queries.push(text); return { recordset: queries.length === 1 ? rows : [] }; } }; return request; } } as any;
}
test("a saved record keeps its payload exactly, on one line", async () => {
    const [line, ...rest] = await historyLines(await encodeHistory([row(1)]));
    assert.equal(rest.length, 0);
    assert.ok(line!.includes('"cost":0.10'));
    assert.deepEqual(JSON.parse(line!), { ...row(1), recorded_at: "2026-12-21T10:00:00.123Z", payload: { cost: 0.1, note: "a\nb" } });
});
test("rows are deleted only after their file reads back the same, one day at a time", async () => {
    const good = pool([row(1), row(2)]), files = memory();
    assert.deepEqual(await archivePage(good, files, "listing_verdicts", new Date()), { moved: 1, until: row(1).recorded_at });
    assert.equal(good.queries.filter((q: string) => /DELETE target/.test(q)).length, 1);
    assert.match([...files.saved.keys()][0]!, /^listing_verdicts\/2026-12-21\/[a-f0-9-]{36}\.ndjson\.gz$/);
    for (const files of [memory(bytes => bytes.subarray(1)), { ...memory(), get: async () => null }]) {
        const bad = pool([row(1)]);
        await assert.rejects(archivePage(bad, files, "listing_verdicts", new Date()), /stay in the database/);
        assert.ok(!bad.queries.some((q: string) => /DELETE/.test(q)));
    }
});
test("a seller deletion rewrites the files that list them and takes the place of one still being saved", async () => {
    const files = memory();
    files.saved.set("a/b.gz", await encodeHistory([row(1, "x"), row(2, "y")]));
    await purgeHistory(pool([{ path: "a/b.gz", ready: true }]), ["x"], files);
    assert.deepEqual((await historyLines(files.saved.get("a/b.gz")!)).map(line => JSON.parse(line).seller_key), ["y"]);
    await purgeHistory(pool([{ path: "a/late.gz", ready: false }]), ["x"], files);
    await assert.rejects(files.put("a/late.gz", await encodeHistory([row(1, "x")]), "", null), /412/);
    assert.deepEqual(await historyLines(files.saved.get("a/late.gz")!), []);
});
test("two jobs saving the same page never share a file", async () => {
    const files = memory();
    for (let n = 0; n < 2; n++) await archivePage(pool([row(1)]), files, "listing_verdicts", new Date());
    assert.equal(files.saved.size, 2);
});
test("two deletions rewriting one file can't bring back each other's seller", async () => {
    const files = memory(), path = "a/b.gz";
    files.saved.set(path, await encodeHistory([row(1, "x"), row(2, "y"), row(3, "z")]));
    const slow = { ...files, get: async (name: string) => { const file = await files.get(name); await purgeHistory(pool([{ path, ready: true }]), ["y"], files); return file; } };
    const first = pool([{ path, ready: true }]);
    await assert.rejects(purgeHistory(first, ["x"], slow), /412/);
    assert.ok(!first.queries.some((q: string) => /DELETE h/.test(q)));
    await purgeHistory(pool([{ path, ready: true }]), ["x"], files);
    assert.deepEqual((await historyLines(files.saved.get(path)!)).map(line => JSON.parse(line).seller_key), ["z"]);
});
test("the saved hash follows the file when another deletion rewrites it first", async () => {
    const files = memory(), path = "a/b.gz", saved: string[] = [];
    files.saved.set(path, await encodeHistory([row(1, "x"), row(2, "y"), row(3, "z")]));
    let reads = 0;
    const slow = { ...files, get: async (name: string) => { if (++reads === 2) await purgeHistory(pool([{ path, ready: true }]), ["x", "y"], files); return files.get(name); } };
    const first = pool([{ path, ready: true }]), request = first.request;
    first.request = () => { const made = request(), input = made.input; made.input = (name: string, type: unknown, value: string) => { if (name === "sha") saved.push(value); return input(name, type, value); }; return made; };
    await purgeHistory(first, ["x"], slow);
    assert.equal(saved.length, 2);
    assert.equal(saved[1], createHash("sha256").update(files.saved.get(path)!).digest("hex"));
    const restless = { ...files, get: async (name: string) => { const file = (await files.get(name))!; return { ...file, bytes: await encodeHistory([row(1 + reads++ % 9, "z")]) }; } };
    const never = pool([{ path, ready: true }]);
    await assert.rejects(purgeHistory(never, ["x"], restless), /changed while/);
    assert.ok(!never.queries.some((q: string) => /DELETE h/.test(q)));
});
test("a finished file that is missing never counts as cleaned", async () => {
    const files = memory();
    await assert.rejects(purgeHistory(pool([{ path: "a/gone.gz", ready: true }]), ["x"], files), /missing/);
    assert.equal(files.saved.size, 0);
});
test("a bad storage setting is reported without stopping the app", t => {
    const log = t.mock.method(console, "error", () => {});
    startHistoryArchive(new AbortController().signal, { POKESCOUT_HISTORY_ARCHIVE: "true", POKESCOUT_PHOTO_ACCOUNT: "same1", POKESCOUT_HISTORY_ACCOUNT: "same1" });
    assert.match(String(log.mock.calls[0]!.arguments[0]), /separate storage accounts/);
});
test("photos and history can't share a storage account", () => {
    assert.throws(() => storageAccount("history", { POKESCOUT_PHOTO_ACCOUNT: "same1", POKESCOUT_HISTORY_ACCOUNT: "same1" }), /separate/);
    assert.equal(storageAccount("history", { POKESCOUT_PHOTO_ACCOUNT: "one", POKESCOUT_HISTORY_ACCOUNT: "two" }), "two");
});
