import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { BenchmarkEvidence, benchmarkEvidence, localBenchmarkEvidence } from "../../server/search/benchmark-evidence.ts";
import { parseCardSearch, runCardSearch, type SearchItem } from "../../server/search/card-search.ts";
import { createSearchRuns } from "../../server/search/search-run.ts";
import { DATA_DIR } from "../../server/lib/paths.ts";
import type { DealEvaluation } from "../../shared/deals.ts";
import type { ListingDetails } from "../../server/ebay/listings.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { SearchRunEvent } from "../../shared/search-pipeline.ts";

async function archive(folder: string) {
    const manifest = JSON.parse(await fs.readFile(path.join(folder, "manifest.json"), "utf8"));
    return Promise.all(manifest.records.map(async (entry: { kind: string; sequence: number; capturedAt: string; savedAt: string }) => {
        assert.ok(entry.savedAt >= entry.capturedAt);
        return { ...entry, facts: JSON.parse(await fs.readFile(path.join(folder, entry.sequence + ".json"), "utf8")) };
    }));
}

test("raw search archives every returned row, including rejected and unfinished copies, without changing work or outcome", async t => {
    const id = randomUUID();
    const criteria = { name: "Eevee", set: "Jungle", number: "51/64" }; // Omitted grader defaults to raw.
    const row = (n: number, price: string): SearchItem => ({ itemId: "v1|" + (120000000000 + n) + "|0",
        title: "Eevee Jungle 51/64", buyingOptions: ["FIXED_PRICE"], price: { value: price, currency: "USD" } });
    const chosen = row(1, "20"), unfinished = row(2, "30"), filtered = row(3, "15");
    chosen.shippingOptions = [{ shippingCost: { value: "0", currency: "USD" } }];
    filtered.seller = { feedbackPercentage: "80" };
    const original = process.env.POKESCOUT_BENCHMARK_EVIDENCE;
    t.after(() => { if (original === undefined) delete process.env.POKESCOUT_BENCHMARK_EVIDENCE; else process.env.POKESCOUT_BENCHMARK_EVIDENCE = original; });
    const root = path.join(DATA_DIR, "benchmark-evidence");
    let captured: BenchmarkEvidence | undefined;
    async function search(enabled: boolean) {
        process.env.POKESCOUT_BENCHMARK_EVIDENCE = enabled ? "1" : "0";
        const calls: string[] = [];
        const runs = createSearchRuns({
            search: (input, signal, onBatch) => runCardSearch(parseCardSearch(input), {
                search: async () => {
                    calls.push("browse"); captured = benchmarkEvidence();
                    return { total: 4, itemSummaries: [chosen, unfinished, filtered, chosen],
                        benchmarkOrigin: { source: "browse-cache", retrievedAt: null } };
                },
                destination: () => null, now: () => new Date("2026-01-01T00:00:00Z"), searchId: () => id,
                quoteShipping: item => item.shippingOptions?.length ? 0 : null,
            }, signal, onBatch),
            admit: async () => { calls.push("admit"); },
            review: async input => { calls.push("review " + (input as {listingId: string}).listingId); throw new Error("offline"); },
            workers: 1, replay: () => "off",
        });
        await runs.start(id, { kind: "new", criteria });
        const events: SearchRunEvent[] = [];
        await runs.watch(id, event => events.push(event))!.done;
        const outcome = events.find(event => event.type === "outcome");
        assert.ok(outcome);
        return { calls, outcome };
    }
    const off = await search(false);
    assert.equal(captured, undefined);
    const on = await search(true);
    assert.deepEqual(on, off);
    const rows = await archive(path.join(root, captured!.segment));
    const page = rows.find(r => r.kind === "browse-page")!.facts;
    assert.equal(page.rows.length, 4);
    assert.equal(page.retrievedAt, null);
    assert.deepEqual(page.rows.map((r: { shipping: number | null }) => r.shipping), [0, null, null, 0]);
    const admission = rows.findLast(r => r.kind === "admission")!.facts;
    assert.deepEqual([admission.matches, admission.retrieved, admission.candidates], [4, 3, 2]);
    assert.deepEqual(admission.rows.map((r: { reason: string }) => r.reason), ["candidate", "candidate", "seller-feedback-floor"]);
    assert.equal(rows.find(r => r.kind === "decision")!.facts.reviews[unfinished.itemId].state, "failed");
    assert.equal(rows.filter(r => r.kind === "finalist").length, 0);
});

test("gallery versions and direct receipts retain their bytes, source, comparison and original clock", async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "benchmark-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const capture = new BenchmarkEvidence("synthetic", "new", root);
    const directory = path.join(root, capture.segment);
    const old = "2026-01-01T00:00:00Z", source = "https://example.invalid/photo";
    const img = { url: source, dataUrl: "data:image/png;base64,AQID" };
    const details = { id: "a", price: 20, shipping: 0, availability: "ACTIVE", retrievedAt: old } as ListingDetails;
    await capture.run(async () => {
        capture.gallery("a", "initial", "v1", [img, img]);
        img.dataUrl = "data:image/png;base64,BAUG";
        capture.gallery("a", "deep", "v2", [img]);
        const evalA = { checkedAt: old, recommendations: [], evaluatedListingIds: ["a"], excludedListingIds: [] } as unknown as DealEvaluation;
        await Promise.all([capture.compare(async () => {
            await Promise.resolve();
            capture.receipt("a", details, "reused-getItem", "finalist");
            return evalA;
        }), capture.compare(async () => {
            capture.receipt("b", { ...details, id: "b", shipping: null, fromSearchSummary: true, retrievedAt: undefined }, "getItem", "finalist");
            capture.failedFinalist("c", 404);
            return { ...evalA };
        })]);
        capture.event({ type: "outcome", outcome: { status: "complete", criteria: { name: "Eevee" }, note: "", reviews: {}, groups: [], evaluation: evalA } });
        details.price = 999;
    });
    await capture.finish();
    const rows = await archive(directory);
    const photos = rows.filter(r => r.kind === "gallery").map(r => r.facts.photos);
    const h = (values: number[]) => createHash("sha256").update(Buffer.from(values)).digest("hex");
    assert.deepEqual(photos.map(p => p.map((i: { sha256: string }) => i.sha256)), [[h([1,2,3]), h([1,2,3])], [h([4,5,6])]]);
    assert.deepEqual([...await fs.readFile(path.join(directory, "photos", photos[0][0].sha256))], [1,2,3]);
    assert.equal((await fs.readdir(path.join(directory, "photos"))).length, 2);
    const a = rows.find(r => r.kind === "finalist" && r.facts.listingId === "a")!.facts;
    const b = rows.find(r => r.kind === "finalist" && r.facts.listingId === "b")!.facts;
    assert.deepEqual([a.source, a.retrievedAt, a.price, a.shipping], ["reused-getItem", old, 20, 0]);
    assert.deepEqual([b.source, b.retrievedAt, b.shipping], ["search-summary", null, null]);
    assert.equal(rows.find(r => r.kind === "decision")!.facts.comparison, a.comparison);
    assert.equal(rows.find(r => r.kind === "finalist-error")!.facts.comparison, b.comparison);
    assert.notEqual(a.comparison, b.comparison);
});

test("archive failure is isolated from completed comparison and replay does not capture", async t => {
    const file = path.join(await fs.mkdtemp(path.join(os.tmpdir(), "benchmark-error-")), "not-a-directory");
    t.after(() => fs.rm(path.dirname(file), { recursive: true, force: true }));
    await fs.writeFile(file, "");
    const cap = new BenchmarkEvidence("offline", "new", file);
    const answer = { recommendations: [] } as unknown as DealEvaluation;
    assert.equal(await cap.compare(async () => answer), answer);
    const warn = t.mock.method(console, "warn", () => {});
    await cap.finish();
    assert.equal(warn.mock.callCount(), 1);
    assert.equal(localBenchmarkEvidence("offline", "new", "events"), undefined);
});

test("a malformed review costs its record, never the search", async t => {
    const id = randomUUID(), root = path.join(DATA_DIR, "benchmark-evidence");
    const original = process.env.POKESCOUT_BENCHMARK_EVIDENCE;
    t.after(() => { if (original === undefined) delete process.env.POKESCOUT_BENCHMARK_EVIDENCE; else process.env.POKESCOUT_BENCHMARK_EVIDENCE = original; });
    const warn = t.mock.method(console, "warn", () => {});
    const item: SearchItem = { itemId: "v1|120000000001|0", title: "Eevee Jungle 51/64", buyingOptions: ["FIXED_PRICE"],
        price: { value: "20", currency: "USD" }, shippingOptions: [{ shippingCost: { value: "0", currency: "USD" } }] };
    let captured: BenchmarkEvidence | undefined;
    async function search(enabled: boolean) {
        process.env.POKESCOUT_BENCHMARK_EVIDENCE = enabled ? "1" : "0";
        let unreadable = 0;
        const runs = createSearchRuns({
            search: (input, signal, onBatch) => runCardSearch(parseCardSearch(input), {
                search: async () => { captured = benchmarkEvidence(); return { total: 1, itemSummaries: [item] }; },
                destination: () => null, now: () => new Date("2026-01-01T00:00:00Z"), searchId: () => id, quoteShipping: () => 0,
            }, signal, onBatch),
            admit: async () => {},
            // Only the recorder reads this summary, so the search itself has no trouble with the review.
            review: async () => ({ listingId: item.itemId, identityStatus: "conflicting", verdict: "conflicting-evidence", warnings: [],
                conditionAssessment: Object.defineProperty({ grade: null, findings: [] }, "summary", { get() { unreadable++; throw new Error("malformed review"); } }),
            }) as unknown as ListingReview,
            workers: 1, replay: () => "off",
        });
        await runs.start(id, { kind: "new", criteria: { name: "Eevee", set: "Jungle", number: "51/64" } });
        const events: SearchRunEvent[] = [];
        await runs.watch(id, event => events.push(event))!.done;
        const outcome = events.find(event => event.type === "outcome");
        assert.ok(outcome, "the search still finishes");
        return { types: events.map(event => event.type), status: outcome.outcome.status, reviewed: Object.keys(outcome.outcome.reviews), unreadable };
    }
    const off = await search(false);
    assert.equal(captured, undefined);
    assert.equal(off.unreadable, 0);
    const { unreadable, ...on } = await search(true);
    assert.ok(unreadable > 0, "the recorder met the malformed review");
    assert.deepEqual({ ...on, unreadable: 0 }, off);
    const manifest = JSON.parse(await fs.readFile(path.join(root, captured!.segment, "manifest.json"), "utf8"));
    assert.ok(manifest.errors > 0);
    assert.ok(manifest.records.some((row: { kind: string }) => row.kind === "admission"));
    assert.ok(warn.mock.calls.some(call => /could not be saved completely/.test(String(call.arguments[0]))));
});

test("no recorder entry point throws, now or later, on values it cannot read", async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "benchmark-malformed-"));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    t.mock.method(console, "warn", () => {});
    const late: unknown[] = [], onLate = (error: unknown) => { late.push(error); };
    process.on("unhandledRejection", onLate);
    t.after(() => { process.off("unhandledRejection", onLate); });
    const capture = new BenchmarkEvidence("offline", "new", root);
    capture.event({ type: "reviewed", listingId: "a", entry: undefined, completed: 1 } as unknown as SearchRunEvent);
    capture.event({ type: "outcome", outcome: { status: "complete", reviews: { a: null } } } as unknown as SearchRunEvent);
    capture.event({ type: "outcome" } as unknown as SearchRunEvent);
    capture.gallery("a", "initial", "v1", [{ url: "x" }] as never);
    capture.gallery("a", "initial", "v1", [{ url: "x", dataUrl: { length: 1 } }] as never); // Fails later, while saving.
    capture.receipt("a", undefined as unknown as ListingDetails, "getItem", "finalist");
    capture.record("unreadable", () => { throw new Error("malformed"); });
    assert.equal(await capture.compare(async () => null as unknown as DealEvaluation), null);
    await assert.rejects(capture.compare(async () => { throw new Error("the comparison's own failure"); }), /own failure/);
    await capture.finish();
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(late, []);
    const manifest = JSON.parse(await fs.readFile(path.join(root, capture.segment, "manifest.json"), "utf8"));
    assert.equal(manifest.errors, 8);
});
