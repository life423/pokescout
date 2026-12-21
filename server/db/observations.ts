import { stageCost, wakeCostWorker } from "./cost-reconciliation.ts";
import { AsyncLocalStorage } from "node:async_hooks";
import { createHash } from "node:crypto";
import sql from "mssql";
import type { ListingDetails } from "../ebay/listings.ts";
import { identifiers } from "../ebay/deletion-notice.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { PhotoGradeResult } from "../../shared/photo-grade.ts";
import { dbSettings } from "./config.ts";
import { startDatabase } from "./index.ts";
import { getPool } from "./pool.ts";

const costs = new AsyncLocalStorage<{ usd: number; models: Set<string> }>();
export function withReviewCost<T>(run: () => T) { return costs.run({ usd: 0, models: new Set() }, run); }
export function recordCharge(model: string, usd: number) {
    const current = costs.getStore();
    if (current) { current.usd += usd; current.models.add(model); }
}

const tables = ["grade_results","listing_verdicts","search_runs","search_decisions","catalog_photo_labels","scan_identifications","value_snapshots","movers_daily","auction_predictions","ai_costs","ebay_listing_history","shared_assessments"] as const;
type Table = typeof tables[number];
export interface Observation {
    table: Table; key: string; search?: string; item?: string; seller?: string; data: Record<string, unknown>;
}
export const digest = (value: string) => createHash("sha256").update(value).digest("hex");
export const historyEnabled = (value: string | undefined) => value === "true";
export const sellerKey = (seller?: { username: string | null } | null) => seller?.username ? identifiers({ username: seller.username })[0] : undefined;
export function printing(card?: { name?: string | null; set?: string | null; number?: string | null; catalogId?: string; edition?: string | null; finish?: string | null; firstEdition?: boolean | null } | null) {
    if (!card) return null;
    const { name, set, number, catalogId, edition, finish, firstEdition } = card;
    return { name, set, number, catalogId, edition, finish, firstEdition };
}

export function gradeRow(owner: string, result: PhotoGradeResult, notes: string | null, photos: string[]): Observation {
    const { id, status, card, condition, psa, cgc, areas, summary, noteAnswers, retake, reused } = result;
    return { table: "grade_results", key: digest(id), search: id, data: { owner: digest(owner), photoHashes: photos.map(digest),
        photoCount: photos.length, costUsd: reused ? 0 : null,
        status, card, condition, psa, cgc, areas, summary, notes, noteAnswers, retake, reused } };
}

export function listingRows(details: ListingDetails, review: ListingReview, photos: { hash: string }[], model: string, search: string,
    history = historyEnabled(process.env.STORE_EBAY_LISTING_HISTORY)): Observation[] {
    const seller = sellerKey(details.seller), item = details.id;
    if (!seller) return [];
    const rows: Observation[] = [];
    const { checkedAt, reviewStage, verdict, printingStatus, conditionAssessment: assessment } = review;
    if (photos.length && review.analysisOutcome !== "invalid-response") {
        const usage = costs.getStore();
        const hashes = photos.map(p => p.hash);
        const photoHash = digest(JSON.stringify(hashes));
        rows.push({ table: "listing_verdicts", key: digest(JSON.stringify([item, photoHash, model, reviewStage, review.sourceFingerprint, search])),
            seller, item, search, data: { hashes, photoHash, checkedAt, reviewStage, model: usage?.models.size ? [...usage.models].join(",") : model,
                costUsd: usage?.usd ?? 0, verdict, printingStatus,
                printing: printing(review.identifiedCard), identity: review.resolvedIdentity?.filter(r => r.source === "photo").map(({ field, value }) => ({ field, value })),
                grade: assessment?.grade, cgcGrade: assessment?.cgcGrade, condition: assessment?.condition, coverage: assessment?.coverage,
                findings: assessment?.findings, confidence: assessment?.confidence } });
    }
    if (history) {
        const { title, price, shipping, buyingOption, endTime } = details;
        rows.push({ table: "ebay_listing_history", key: digest(JSON.stringify([item, search, checkedAt])), seller, item, search,
            data: { title, price, shipping, buyingOption, endTime, sellerId: details.seller!.username, checkedAt } });
    }
    return rows;
}

export function decision(review: ListingReview | undefined, dropped: boolean, skip?: string) {
    if (dropped) return "finalist-dropped";
    if (skip) return skip;
    if (!review) return "not-started";
    if (review.preflightExcluded) return "preflight";
    if (review.verdict === "conflicting-evidence" || review.identityTriage === "rejected") return "rejected";
    if (review.analysisOutcome === "invalid-response" || review.analysisOutcome === "no-usable-photos") return review.analysisOutcome;
    if (review.refreshedTerms?.total === null) return "no-quote";
    return review.eligibleForComparison ? "not-picked" : review.reviewStage === "condition" ? "condition" : "identity";
}

// The billing ledger and deletion queue remain authoritative. Only the secondary
// analytics copy can be shed when SQL is unavailable. One writer per process.
export function batchWriter(write: (rows: Observation[]) => Promise<void>) {
    const pending: Observation[] = [];
    let timer: NodeJS.Timeout | undefined, running: Promise<void> | undefined;
    async function drain() {
        while (pending.length) {
            const rows = pending.splice(0, 256);
            try { await write(rows); } catch { /* a failed mirror cannot affect the request */ }
        }
    }
    function flush(): Promise<void> {
        clearTimeout(timer); timer = undefined;
        return running ??= drain().finally(() => { running = undefined; if (pending.length) schedule(); });
    }
    function schedule() {
        if (!timer && !running) timer = setTimeout(() => void flush(), 350).unref();
    }
    return { add(row: Observation) { if (pending.length < 8192) { pending.push(row); schedule(); } }, flush };
}

async function connection() {
    const settings = dbSettings();
    if (!settings || !await startDatabase()) throw new Error("Observation database unavailable");
    return getPool(settings);
}
const lock = `SET XACT_ABORT ON; BEGIN TRANSACTION;
DECLARE @status int;
EXEC @status = sys.sp_getapplock @Resource='observation_writes', @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=5000;
IF @status < 0 THROW 51001, 'Observation writer busy', 1;`;
export function mergeStatement(t: Table) {
    const ordered = t === "search_runs" || t === "search_decisions";
    const revision = (prefix: string) => `COALESCE(TRY_CONVERT(bigint,JSON_VALUE(${prefix}payload,'$.revision')),0)`;
    const order = ordered ? `${revision("")} DESC, seq DESC` : t === "shared_assessments" ? "seq ASC" : "seq DESC";
    const newer = ordered ? ` AND ${revision("s.")} > ${revision("target.")}` : "";
    // Match legacy random keys by search ID. Move the key only when a newer run
    // replaces the legacy snapshot, so previous decision joins stay intact.
    const keyUpdate = t === "search_runs" ? "row_key=s.row_key, " : "";
    const match = t === "search_runs" ? "target.search_id=s.search_id" : "target.row_key=s.row_key";
    const partition = t === "search_runs" ? "search_id" : "row_key";
    return `
    ;WITH src AS (SELECT *,ROW_NUMBER() OVER(PARTITION BY ${partition} ORDER BY ${order}) AS rn FROM #incoming WHERE kind='${t}')
    MERGE dbo.${t} AS target USING
    (SELECT * FROM src WHERE rn=1 AND NOT EXISTS(SELECT 1 FROM dbo.seller_erasure WHERE fingerprint=src.seller_key)
       ${t === "grade_results" ? "AND NOT EXISTS(SELECT 1 FROM dbo.grade_erasure WHERE grade_key=src.row_key)" : ""}
       ${t === "search_decisions" ? `AND EXISTS(SELECT 1 FROM dbo.search_runs r WHERE r.search_id=src.search_id AND ${revision("r.")}=${revision("src.")})` : ""}) AS s
    ON ${match}
    ${t === "shared_assessments" || t === "ai_costs" ? "" : `WHEN MATCHED${newer} THEN UPDATE SET ${keyUpdate}payload=s.payload, recorded_at=SYSUTCDATETIME(),seller_key=s.seller_key`}
    WHEN NOT MATCHED THEN INSERT (row_key,search_id,item_id,seller_key,payload) VALUES(s.row_key,s.search_id,s.item_id,s.seller_key,s.payload);`;
}

export async function persist(rows: Observation[]) {
    const selected = tables.filter(t => rows.some(r => r.table === t));
    if (!selected.length) return;
    const pool = await connection();
    const statements = selected.map(mergeStatement).join("\n");
    const costsChanged = selected.some(t => t === "ai_costs" || t === "search_runs" || t === "grade_results");
    await pool.request().input("batch", sql.NVarChar(sql.MAX), JSON.stringify(rows.map(stageCost))).query(`
    SELECT CONVERT(int,j.[key]) seq, r.* INTO #incoming FROM OPENJSON(@batch) j CROSS APPLY OPENJSON(j.value)
      WITH(kind varchar(40) '$.table', row_key char(64) '$.key', search_id varchar(128) '$.search',
        item_id varchar(120) '$.item', seller_key char(64) '$.seller', payload nvarchar(max) '$.data' AS JSON) r;
    ${lock}
    ${statements}
    ${costsChanged ? `MERGE dbo.cost_jobs AS j USING (SELECT DISTINCT search_id FROM #incoming
      WHERE kind IN ('ai_costs','search_runs','grade_results') AND search_id IS NOT NULL) AS incoming
    ON j.search_id=incoming.search_id
    WHEN MATCHED THEN UPDATE SET search_id=incoming.search_id
    WHEN NOT MATCHED THEN INSERT(search_id) VALUES(incoming.search_id);` : ""}
    COMMIT; DROP TABLE #incoming;`);
    if (costsChanged) wakeCostWorker();
}

export function correctScan<T>(scan: { options: T[] }, index: unknown) {
    if (typeof index === "number" && Number.isSafeInteger(index) && index >= 0) return scan.options[index];
}
type ScanOption = ReturnType<typeof printing>;
interface Scan { photoHash: string; reading: ScanOption; options: ScanOption[]; resolved: ScanOption; correction?: ScanOption }
const scans = new Map<string, { expires: number; scan: Scan }>();
export function rememberScan(id: string, scan: Scan) {
    while (scans.size >= 512) scans.delete(scans.keys().next().value!);
    scans.set(id, { expires: Date.now() + 30 * 60_000, scan });
    return { table: "scan_identifications" as const, key: digest(id), search: id, data: { ...scan } };
}
export function confirmScan(id: unknown, index: unknown) {
    if (typeof id !== "string") return;
    const entry = scans.get(id);
    if (!entry || Date.now() >= entry.expires) return;
    const correction = correctScan(entry.scan, index);
    if (!correction || correction === entry.scan.correction) return;
    entry.scan.correction = correction;
    observe(() => ({ table: "scan_identifications", key: digest(id), search: id, data: { ...entry.scan } }));
}

const queue = batchWriter(persist);
export const flushObservations = queue.flush;
export function observe(project: () => Observation | Observation[]) {
    try {
        if (!dbSettings()) return;
        const rows = project();
        for (const row of Array.isArray(rows) ? rows : [rows]) queue.add(row);
    } catch { /* optional */ }
}
// Purges deliberately propagate failures to the durable deletion worker so it
// retries instead of acknowledging an incomplete marketplace deletion.
export async function purgeObservations(keys: string[]) {
    if (!keys.length || !dbSettings()) return;
    const pool = await connection();
    await pool.request().input("keys", sql.NVarChar(sql.MAX), JSON.stringify(keys)).query(`${lock}
    INSERT dbo.seller_erasure(fingerprint) SELECT DISTINCT value FROM OPENJSON(@keys)
      WHERE NOT EXISTS(SELECT 1 FROM dbo.seller_erasure WHERE fingerprint=value);
    ${tables.map(t => "DELETE FROM dbo." + t + " WHERE seller_key IN (SELECT value FROM OPENJSON(@keys));").join("\n")}
    COMMIT;`);
}
