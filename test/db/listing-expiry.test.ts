import { isolatedDataDir } from "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import test from "node:test";
import { createCacheStore } from "../../server/lib/cache.ts";
import { createSearchAudit } from "../../server/db/search-audit.ts";
import { listingRows, type Observation } from "../../server/db/observations.ts";

const hour = 3600_000, start = Date.parse("2026-12-01T12:00:00Z");
const iso = (ms: number) => new Date(ms).toISOString();
const id = "v1|123456789012|0", seller = { username: "synthetic-seller" };
const key = "private-listing-review:v1:" + "a".repeat(64);
function context(checked = start, endTime: string | null = null, availability = "ACTIVE") {
    const listingSnapshot = { id, title: "private-title", seller, price: 72, endTime, checkedAt: iso(start) };
    return { review: { listingId: id, checkedAt: iso(start), listingSnapshot,
        refreshedTerms: { availability, checkedAt: iso(checked), total: 73, endTime, seller },
        conditionAssessment: { grade: 7 }, identifiedCard: { catalogId: "card-42" } } };
}
function fixture() {
    let now = start;
    const entries = new Map<string, any>();
    const cache = createCacheStore({ now: () => now, ignoreAge: () => true, backend: () => "azure-sql", sql: {
        async readCacheEntry(k) { return entries.get(k) ?? null; },
        async readCacheEntries(keys) { return keys.flatMap(k => entries.get(k) ?? []); },
        async writeCacheEntry(entry) { entries.set(entry.key, entry); },
    } });
    return { cache, advance(ms: number) { now = start + ms; } };
}
test("six hours is exclusive even on replay and batch reads", async () => {
    const { cache, advance } = fixture();
    await cache.write(key, context());
    advance(6 * hour - 1);
    assert.ok(await cache.read(key, 12));
    advance(6 * hour);
    assert.deepEqual(await cache.readMany([key], Infinity), [null]);
    assert.equal(await cache.read(key, Infinity), null);
});
test("a retry with a newer check cannot renew the original 24-hour deadline", async () => {
    const { cache, advance } = fixture();
    await cache.write(key, context());
    advance(23 * hour);
    await cache.write(key, context(start + 23 * hour));
    advance(24 * hour - 1);
    assert.ok(await cache.read(key, Infinity));
    advance(24 * hour);
    assert.equal(await cache.read(key, Infinity), null);
});
test("known end immediately hides every duplicate, even from a file cache", async () => {
    let now = start;
    const cache = createCacheStore({ directory: isolatedDataDir, backend: () => "file", now: () => now });
    await cache.write(key, context(start, iso(start + 1000)));
    assert.ok(await cache.read(key, 12));
    now += 1000;
    assert.equal(await cache.read(key, 12), null);
    await cache.write(key, context(start, null, "UNAVAILABLE"));
    assert.equal(await cache.read(key, 12), null);
});
test("expired picks and verdicts cannot retain IDs or duplicate listing payloads", async () => {
    const rows: Observation[] = [];
    const audit = createSearchAudit(async () => ({ costUsd: 0, pendingUsd: 0, ebayCalls: 0 }), project => rows.push(...project()));
    const { review } = context(start, iso(start), "UNAVAILABLE");
    const listing = review.listingSnapshot;
    await audit({ searchId: "search", startedAt: 0, metrics: {}, reviews: { [id]: { result: review } },
        data: { verified: [listing], candidates: [listing], checkedAt: iso(start) },
        events: [{ type: "outcome", outcome: { status: "complete", evaluation: { checkedAt: iso(start),
            recommendations: [{ listingId: id, total: 73, sourceFingerprint: "private-key" }] } } }] } as any);
    assert.equal(rows[0]!.data.picks, 1);
    const pick = rows.find(row => row.table === "search_decisions")!;
    assert.deepEqual(pick.data, { catalogId: "card-42", grade: 7, pickFound: true, date: "2026-12-01" });
    assert.equal(pick.search, undefined);
    assert.equal(pick.seller, undefined);
    rows.push(...listingRows(listing as any, review as any, [{ hash: "private-photo" }], "model", "search"));
    assert.doesNotMatch(JSON.stringify(rows), /123456789012|private-|synthetic-seller|listingSnapshot|refreshedTerms/);
});

test("legacy SQL decisions, verdicts, history and shared copies have a cleanup and read guard", async () => {
    const { loadSchemaFiles } = await import("../../server/db/migrate.ts");
    const schema = (await loadSchemaFiles()).find(f => f.name === "listing_expiry");
    assert.ok(schema);
    const sql = schema.batches.join("\n");
    assert.match(sql, /ALTER VIEW dbo.deal_audit/i);
    assert.match(sql, /CAST\(NULL AS varchar\(120\)\) AS item_id/i);
    for (const table of ["search_decisions", "listing_verdicts", "shared_assessments", "ebay_listing_history"])
        assert.match(sql, new RegExp("dbo[.]" + table));
    assert.doesNotMatch(sql, /auction_predictions|sold_sales|prediction_results/);
});

test("a known end in one copy invalidates the whole dev replay including nested recommendations", async () => {
    const { createSearchRecordings } = await import("../../server/search/search-recordings.ts");
    let time = start;
    const store = createSearchRecordings(isolatedDataDir, () => time);
    const criteria = { name: "Lugia", grader: "raw" };
    const result = { candidates: [context(start, iso(start + 1000)).review.listingSnapshot], verified: [] };
    await store.save("test", criteria as any, { batches: [], result } as any, { job: { kind: "new" }, events: [
        { t: 0, event: { type: "outcome", outcome: { evaluation: { recommendations: [{ listingId: id, total: 73 }] } } } as any },
    ] });
    assert.ok(await store.find(criteria, "test"));
    time += 1000;
    assert.equal(await store.find(criteria, "test"), null);
    assert.deepEqual(await store.list(), []);
});

test("a stale retry cannot renew freshness or revive a known end", async () => {
    const { cache, advance } = fixture();
    await cache.write(key, context(start, iso(start + hour)));
    advance(hour);
    await cache.write(key, context());
    assert.equal(await cache.read(key, 12), null);
});
test("the file sweep removes nested stale copies on disk and remains idempotent", async () => {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const { sellerPrivacy } = await import("../../server/ebay/seller-privacy.ts");
    const directory = await fs.mkdtemp(path.join(isolatedDataDir, "cleanup-"));
    const cache = createCacheStore({ directory, backend: () => "file", now: () => start });
    await cache.write(key, context());
    await cache.write("private-search-work:v1:test:inventory", { candidates: [context().review.listingSnapshot], identityCandidateIds: [id] });
    const privacy = sellerPrivacy(directory, () => start + 6 * hour);
    await privacy.sweep();
    await privacy.sweep();
    for (const file of await fs.readdir(directory))
        assert.doesNotMatch(await fs.readFile(path.join(directory, file), "utf8"), /123456789012|private-title|synthetic-seller/);
});
test("a routine sweep skips an unchanged listing copy until it is due, then removes it, across restarts", async () => {
    const fs = await import("node:fs/promises");
    const path = await import("node:path");
    const { sellerPrivacy } = await import("../../server/ebay/seller-privacy.ts");
    const directory = await fs.mkdtemp(path.join(isolatedDataDir, "cleanup-due-"));
    let time = start;
    const cache = createCacheStore({ directory, backend: () => "file", now: () => time });
    const sweep = () => sellerPrivacy(directory, () => time).sweep();
    await cache.write(key, context());
    await cache.write("browse-page:no-seller", { itemSummaries: [{ itemId: id }], retrievedAt: iso(start) });
    // A record written before listing copies had an expiry must not hide them.
    const names = (await fs.readdir(directory)).filter(name => name.endsWith(".json"));
    const stats = await Promise.all(names.map(name => fs.stat(path.join(directory, name))));
    await fs.writeFile(path.join(directory, ".seller-scan"), JSON.stringify({ version: 1,
        files: Object.fromEntries(names.map((name, i) => [name, [stats[i]!.mtimeMs, stats[i]!.size, null]])) }));
    assert.equal((await sweep()).read, 2);
    time = start + 6 * hour - 1;
    assert.equal((await sweep()).read, 0);
    time++;
    assert.equal((await sweep()).read, 2);
    for (const name of names) assert.doesNotMatch(await fs.readFile(path.join(directory, name), "utf8"), /123456789012|private-title/);
});
test("replay cannot resurrect expired eBay cache copies but unrelated data keeps its policy", async () => {
    const { cache, advance } = fixture();
    const keys = ["ebay:item:" + id, "browse-page:test", "raw-search-summaries:v1:test", "private-search-work:v1:test"];
    for (const k of [...keys, "pkmnprices:independent"]) await cache.write(k, { id, retrievedAt: iso(start) });
    advance(24 * hour);
    assert.deepEqual(await cache.readMany(keys, Infinity), keys.map(() => null));
    assert.ok(await cache.read("pkmnprices:independent", Infinity));
});

test("held in-memory summaries cannot outlive the listing end", async t => {
    const { withProviderContext } = await import("../../server/lib/provider-context.ts");
    const { rememberSearchSummaries, searchSummaryDetails } = await import("../../server/ebay/listings.ts");
    let time = start;
    t.mock.method(Date, "now", () => time);
    await withProviderContext({ searchId: "offline-end" }, async () => {
        await rememberSearchSummaries([{ itemId: id, title: "synthetic", buyingOptions: ["FIXED_PRICE"],
            image: { imageUrl: "https://i.ebayimg.com/images/g/test/s-l1600.jpg" }, itemEndDate: iso(start + 1000), price: { value: "12.00", currency: "USD" } }]);
        assert.ok(await searchSummaryDetails(id));
        time += 1000;
        assert.equal(await searchSummaryDetails(id), null);
    });
});

test("SQL cache cleanup selects stale copies only and guards against concurrent replacements", async () => {
    const { expireProviderBatch } = await import("../../server/storage/listing-cleanup.ts");
    const rows = ["stale", "live", "other"].map((hash, i) => ({
        hash, key: i === 2 ? "pkmnprices:x" : key, savedAt: iso(start), revision: "version-" + i,
        payload: JSON.stringify({ data: context(i === 1 ? start + 5 * hour : start) }),
    }));
    const deleted: unknown[] = [];
    const db = { async query(sql: string, args: Record<string, string>) {
        if (sql.includes("DELETE")) {
            assert.match(sql, /HASHBYTES/);
            deleted.push(...JSON.parse(args.expired));
            return [];
        }
        return rows;
    } };
    await expireProviderBatch(db as any, "", start + 6 * hour);
    assert.deepEqual(deleted, [{ hash: "stale", revision: "version-0" }]);
});

test("a stronger paid grade cannot mask an ended offer during review replacement", async () => {
    const { saveReviewContext, readReviewContext } = await import("../../server/search/review-context.ts");
    const at = new Date().toISOString();
    const terminalId = "v1|223456789012|0";
    const review = { ...context().review, listingId: terminalId, listingSnapshot: undefined,
        photos: [], observations: [], checkedAt: at, reviewStage: "condition",
        reviewStatus: "complete", sourceFingerprint: "same", refreshedTerms: { availability: "ACTIVE", checkedAt: at } };
    await saveReviewContext("terminal", { name: "Lugia", grader: "raw" } as any, review as any);
    assert.ok(await readReviewContext("terminal", terminalId));
    await saveReviewContext("terminal", { name: "Lugia", grader: "raw" } as any, { ...review, reviewStage: "identity",
        refreshedTerms: { availability: "UNAVAILABLE", checkedAt: at } } as any);
    assert.equal(await readReviewContext("terminal", terminalId), null);
});

test("reattaching cannot replay an ended listing from a finished in-memory search", async t => {
    const { createSearchRuns } = await import("../../server/search/search-run.ts");
    let now = start;
    t.mock.method(Date, "now", () => now);
    const result = { searchId: "offline-run", query: "Lugia", checkedAt: iso(start), shippingDestination: null,
        totalFound: 1, searched: 1, detailChecks: 0, excluded: 0, verified: [], best: null, identityCandidateIds: [id],
        candidates: [{ ...context(start, iso(start + 1000)).review.listingSnapshot, title: "Lugia", images: [], reasons: [], match: "candidate" }] };
    const runs = createSearchRuns({ search: async (_input, _signal, emit) => { await emit!(result as any); return result as any; },
        admit: async () => {}, review: async () => { throw Error("offline"); }, workers: 1, recordings: null });
    await runs.start(result.searchId, { kind: "new", criteria: { name: "Lugia", grader: "raw" } });
    await runs.watch(result.searchId, () => {})!.done;
    assert.ok(runs.watch(result.searchId, () => {}));
    now += 1000;
    assert.equal(runs.watch(result.searchId, () => {}), null);
});

test("unknown activity, invalid end, future proof and a shortened caller TTL fail closed", async () => {
    for (const copy of [context(start, null, "UNKNOWN"), context(start, "bad"), context(start + hour)]) {
        const { cache } = fixture();
        await cache.write(key, copy);
        assert.equal(await cache.read(key, Infinity), null);
    }
    const { cache, advance } = fixture();
    await cache.write(key, context());
    advance(hour);
    assert.equal(await cache.read(key, 1), null);
});

test("an unavailable detail vetoes a separate active review and inventory in the same cache", async () => {
    const { cache } = fixture();
    const inventory = "private-search-work:v1:duplicate:inventory";
    await cache.write(key, context());
    await cache.write(inventory, { identityCandidateIds: [id], candidates: [context().review.listingSnapshot] });
    await cache.write("ebay:item:" + id, { id, availability: "UNAVAILABLE" });
    assert.deepEqual(await cache.readMany([key, inventory], 12), [null, null]);
});

async function expirySql() {
    const { loadSchemaFiles } = await import("../../server/db/migrate.ts");
    return (await loadSchemaFiles()).find(f => f.name === "listing_expiry")!.batches;
}
async function observationTables() {
    const { DatabaseSync } = await import("node:sqlite");
    const db = new DatabaseSync(":memory:");
    db.exec("ATTACH ':memory:' AS dbo");
    const json = (value: any, path: any) => value === null ? null : JSON.parse(value)[path.slice(2)] ?? null;
    db.function("JSON_VALUE", (value, path) => { const v = json(value, path); return typeof v === "boolean" ? String(v) : typeof v === "object" ? null : v; });
    db.function("JSON_QUERY", (value, path) => { const v = json(value, path); return v && typeof v === "object" ? JSON.stringify(v) : null; });
    db.function("TRY_INT", value => value === null ? null : Number(value));
    for (const table of ["search_runs", "search_decisions"])
        db.exec(`CREATE TABLE dbo.${table}(row_key TEXT PRIMARY KEY, recorded_at TEXT, search_id TEXT, item_id TEXT, seller_key TEXT, payload TEXT)`);
    db.exec("CREATE TABLE dbo.seller_erasure(fingerprint TEXT)");
    const add = (table: string, row: Partial<Observation> & { key: string; data: unknown }) =>
        db.prepare(`INSERT INTO dbo.${table} VALUES(?, '2026-12-01', ?, ?, ?, ?)`)
            .run(row.key, row.search ?? null, row.item ?? null, row.seller ?? null, JSON.stringify(row.data));
    return { db, add };
}
async function auditedRows(revision: number) {
    const { createSearchAudit } = await import("../../server/db/search-audit.ts");
    const rows: Observation[] = [];
    const audit = createSearchAudit(async () => ({ costUsd: 0, pendingUsd: 0, ebayCalls: 0 }) as any, project => { rows.push(...[project()].flat()); });
    const { review } = context();
    const pick = review.listingSnapshot, other = { ...pick, id: "v1|210987654321|0" };
    await audit({ searchId: "search", startedAt: 0, revision: Promise.resolve(revision), metrics: {}, reviews: { [id]: { result: review } },
        data: { verified: [pick, other], candidates: [], checkedAt: iso(start) },
        events: [{ type: "outcome", outcome: { status: "complete", evaluation: { checkedAt: iso(start),
            recommendations: [{ listingId: id, total: 73 }] } } }] } as any);
    const decisions = rows.filter(row => row.table === "search_decisions");
    return { run: rows.find(row => row.table === "search_runs")!, decisions, pick: decisions.find(row => row.data.pickFound)!,
        other: decisions.find(row => row.data.reason)! };
}

test("the deal audit still shows only decisions from the run's latest revision", async () => {
    const view = (await expirySql()).find(batch => /ALTER VIEW dbo.deal_audit/i.test(batch))!;
    const { db, add } = await observationTables();
    const { run, other } = await auditedRows(8);
    add("search_runs", run);
    add("search_decisions", other);
    add("search_decisions", { ...other, key: "stale", data: { ...other.data, revision: 7, reason: "stale" } });
    const select = view.slice(view.search(/\bSELECT\b/)).replaceAll("TRY_CONVERT(int,", "TRY_INT(");
    assert.deepEqual(db.prepare(select).all().map(row => [row.reason, row.item_id]), [[other.data.reason, null]]);
    db.close();
});

test("cleanup leaves newly saved decisions alone and still finds legacy listing copies", async () => {
    const cleanup = (await expirySql()).find(batch => /CREATE PROCEDURE dbo.expire_listing_copies/i.test(batch))!;
    const { db, add } = await observationTables();
    const { decisions, other } = await auditedRows(8);
    assert.equal(other.data.revision, 8);
    for (const row of decisions) add("search_decisions", row);
    add("search_decisions", { ...other, key: "legacy", item: id });
    add("search_decisions", { ...other, key: "unknown", data: { ...other.data, title: "private" } });
    add("search_decisions", { ...other, key: "finding", item: id, data: { kind: "live-finding", note: "saved on request" } });
    // Adapt only SQL Server's row limit and JSON table syntax. The first search uses the
    // item index. The second reads every payload once, after the first finds nothing.
    const searches = [...cleanup.matchAll(/INSERT #decisions (SELECT [\s\S]*?);/g)].map(match => match[1]!
        .replace(/TOP \(\d+\) /, "").replaceAll("OPENJSON(", "json_each(").replaceAll("j.[type] IN (4,5)", "j.type IN ('array','object')"));
    assert.deepEqual(searches.map(sql => db.prepare(sql).all().map(row => row.row_key)), [["legacy"], ["unknown"]]);
    db.close();
});

test("anonymous picks are saved without a search ID while stale decisions are still refused", async () => {
    const { mergeStatement } = await import("../../server/db/observations.ts");
    const { db, add } = await observationTables();
    const { run, pick, other } = await auditedRows(8);
    add("search_runs", run);
    const incoming = [pick, other, { ...other, key: "stale", data: { ...other.data, revision: 7 } }];
    db.exec("CREATE TABLE incoming(kind TEXT, seq INT, row_key TEXT, search_id TEXT, item_id TEXT, seller_key TEXT, payload TEXT)");
    for (const [seq, row] of incoming.entries()) db.prepare("INSERT INTO incoming VALUES('search_decisions',?,?,?,NULL,?,?)")
        .run(seq, row.key, row.search ?? null, row.seller ?? null, JSON.stringify(row.data));
    const sql = mergeStatement("search_decisions").replaceAll("TRY_CONVERT(bigint,", "TRY_INT(").replaceAll("#incoming", "incoming");
    const source = sql.match(/;(WITH src AS [\s\S]*?)\n\s*MERGE/)![1]! + sql.match(/USING\s*\(([\s\S]*?)\) AS s\s+ON/)![1]!;
    assert.deepEqual(db.prepare(source).all().map(row => row.row_key).sort(), [pick.key, other.key].sort());
    assert.match(sql, /WHEN MATCHED AND \(s.search_id IS NULL OR .*revision.*>.*revision.*THEN UPDATE SET .*item_id=NULL/);
    db.close();
});
