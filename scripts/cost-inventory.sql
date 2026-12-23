-- Read-only preflight for 011. No names, listing data, photos or raw payloads.
WITH duplicated AS (
    SELECT search_id, COUNT(*) AS copies, MAX(recorded_at) AS newest
    FROM dbo.search_runs WHERE search_id IS NOT NULL AND COALESCE(JSON_VALUE(payload,'$.kind'),'')<>'live-run'
    GROUP BY search_id HAVING COUNT(*) > 1
)
SELECT d.search_id,d.copies,d.newest,
    SUM(CASE WHEN r.recorded_at=d.newest THEN 1 ELSE 0 END) AS latest_candidates,
    MAX(CAST(JSON_VALUE(r.payload,'$.ebayCalls') AS int)) AS highest_calls,
    MAX(CAST(JSON_VALUE(r.payload,'$.costUsd') AS decimal(19,9))) AS highest_booked,
    (SELECT COUNT(*) FROM dbo.ai_costs c WHERE c.search_id=d.search_id) AS attempts_mirrored
FROM duplicated d JOIN dbo.search_runs r ON d.search_id=r.search_id
    AND COALESCE(JSON_VALUE(r.payload,'$.kind'),'')<>'live-run'
GROUP BY d.search_id,d.copies,d.newest
ORDER BY d.copies DESC,d.search_id;

-- Rollout and recovery for migration 011
-- Validate the full schema with synthetic SQL Server data before release. Stop
-- old writers for cutover because their MERGE statements lack revision guards.
-- The schema transaction rolls back on failure. Rerun this query after migration
-- and check for zero duplicate IDs. Review ambiguous groups in search_run_archive.
-- After commit retain the unique index and sequence during any application
-- recovery. For historical reconstruction union archived rows by row_key with
-- search_runs in an isolated copy only. Never restore grades, sellers or billing
-- from a database backup to reverse an analytics change.
