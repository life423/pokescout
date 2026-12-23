import type { SqlExecutor } from "./client.ts";
import { activeEnds, expiredListingCopy } from "../ebay/listing-expiry.ts";
import { trackSharedWork } from "../lib/shared-work.ts";

// ProviderCache lives on the optional SQL storage backend, which can be a
// different database from observations. Bound each scan and avoid overwriting
// evidence replaced between the read and cleanup, even at the same timestamp.
const revision = "CONVERT(char(64), HASHBYTES('SHA2_256', CONCAT(CONVERT(nvarchar(30),c.saved_at,126), c.payload_json)),2)";
type Copy = { hash: string; key: string; savedAt: Date; payload: string; revision: string };

export async function expireProviderBatch(db: SqlExecutor, after: string, now: number) {
    const batch = await db.query<Copy>(`
        SELECT TOP (32) c.cache_hash AS hash,c.cache_key AS [key],c.saved_at AS savedAt,
            c.payload_json AS payload,${revision} AS revision
        FROM dbo.ProviderCache c WHERE c.cache_hash > @after AND
            c.source IN ('ebay','private-listing-review','private-search-work','browse-page','raw-search-summaries','listing-identity-receipt')
        ORDER BY c.cache_hash`, { after });
    const expired = [];
    for (const row of batch) {
        const savedAt = new Date(row.savedAt).toISOString();
        let data: unknown;
        try { data = JSON.parse(row.payload).data; }
        catch {
            // Preserve corrupt evidence for recovery without stalling later batches.
            console.warn("Unreadable listing cache copy retained for repair.");
            continue;
        }
        if (expiredListingCopy(row.key, data, savedAt, now) || activeEnds.blocked(data, now) || (data === null && row.key.startsWith("ebay:item:")))
            expired.push({ hash: row.hash, revision: row.revision });
    }
    if (expired.length) await db.query(`
        DELETE c FROM dbo.ProviderCache c JOIN OPENJSON(@expired)
        WITH (hash char(64), revision char(64)) e ON c.cache_hash=e.hash
        WHERE ${revision}=e.revision`, { expired: JSON.stringify(expired) });
    return batch.length === 32 ? batch[31]!.hash : "";
}

export function scheduleProviderExpiry(signal: AbortSignal) {
    let after = "", timer: NodeJS.Timeout;
    async function pass() {
        try {
            const { getSqlExecutor } = await import("./client.ts");
            after = await expireProviderBatch(await getSqlExecutor(), after, Date.now());
        } catch {
            console.warn("Listing cache cleanup incomplete. Will retry.");
            after = "";
        }
        if (!signal.aborted) timer = setTimeout(wake, after ? 1000 : 3_600_000).unref();
    }
    function wake() { if (!signal.aborted) void trackSharedWork(pass()); }
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    wake();
}
