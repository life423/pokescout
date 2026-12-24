import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { archivePage, encodeHistory, historyLines, purgeHistory, type HistoryRow } from "../../server/db/history.ts";

const row = (n: number, seller: string | null = null): HistoryRow => ({ row_key: String(n).repeat(64), recorded_at: `2026-12-2${n}T10:00:00.123`, search_id: "s", item_id: "i", seller_key: seller, payload: '{"cost":0.10,\r\n"note":"a\\nb"}' });
function memory(change?: (bytes: Buffer) => Buffer) {
    const saved = new Map<string, Buffer>();
    return { saved, get: async (path: string) => saved.get(path) ?? null, put: async (path: string, bytes: Buffer) => { saved.set(path, change?.(bytes) ?? bytes); } };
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
    assert.deepEqual(JSON.parse(line!), { ...row(1), payload: { cost: 0.1, note: "a\nb" } });
});
test("rows are deleted only after their file reads back the same, one day at a time", async () => {
    const good = pool([row(1), row(2)]), files = memory();
    assert.equal(await archivePage(good, files, "listing_verdicts", new Date()), 1);
    assert.equal(good.queries.filter((q: string) => /DELETE target/.test(q)).length, 1);
    assert.match([...files.saved.keys()][0]!, /^listing_verdicts\/2026-12-21\/[a-f0-9]{24}\.ndjson\.gz$/);
    for (const files of [memory(bytes => bytes.subarray(1)), { ...memory(), get: async () => null }]) {
        const bad = pool([row(1)]);
        await assert.rejects(archivePage(bad, files, "listing_verdicts", new Date()), /stay in the database/);
        assert.ok(!bad.queries.some((q: string) => /DELETE/.test(q)));
    }
});
test("a seller deletion rewrites the files that list them and waits for one still being saved", async () => {
    const files = memory();
    files.saved.set("a/b.gz", await encodeHistory([row(1, "x"), row(2, "y")]));
    await purgeHistory(pool([{ path: "a/b.gz", stale: false }]), ["x"], files);
    assert.deepEqual((await historyLines(files.saved.get("a/b.gz")!)).map(line => JSON.parse(line).seller_key), ["y"]);
    await assert.rejects(purgeHistory(pool([{ path: "a/none.gz", stale: false }]), ["x"], files), /still being saved/);
    await purgeHistory(pool([{ path: "a/none.gz", stale: true }]), ["x"], files);
});
