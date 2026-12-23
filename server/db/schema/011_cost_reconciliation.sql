-- Runs in the schema transaction. Exclude concurrent observation writes and erasures.
DECLARE @status int;
EXEC @status=sys.sp_getapplock @Resource='observation_writes', @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=5000;
IF @status < 0 THROW 51001, 'Observation writer busy', 1;
IF OBJECT_ID('dbo.search_run_archive','U') IS NULL
    CREATE TABLE dbo.search_run_archive (
        row_key char(64) NOT NULL PRIMARY KEY, search_id varchar(128) NOT NULL,
        recorded_at datetime2(3) NOT NULL, payload nvarchar(max) NOT NULL,
        disposition varchar(16) NOT NULL
    );
-- A summary must not contain seller or item fields. Never copy them outside erasure.
IF EXISTS (SELECT 1 FROM dbo.search_runs WHERE seller_key IS NOT NULL OR item_id IS NOT NULL)
    THROW 51002, 'Unexpected listing fields on a search summary', 1;
GO
-- portable history
-- Live-run rows describe a test run and share the app's search ID on purpose. Leave them alone.
-- A tied latest time or decreasing cumulative counter is unsafe to resolve automatically.
;WITH ranked AS (
    SELECT row_key, search_id, recorded_at, payload,
        COUNT(*) OVER (PARTITION BY search_id) AS copies,
        MAX(recorded_at) OVER (PARTITION BY search_id) AS newest,
        CAST(JSON_VALUE(payload,'$.ebayCalls') AS decimal(19,9)) AS calls,
        CAST(JSON_VALUE(payload,'$.costUsd') AS decimal(19,9)) AS spend
    FROM dbo.search_runs WHERE search_id IS NOT NULL AND COALESCE(JSON_VALUE(payload,'$.kind'),'')<>'live-run'
), winners AS (
    SELECT search_id FROM ranked WHERE copies>1
    GROUP BY search_id HAVING SUM(CASE WHEN recorded_at=newest THEN 1 ELSE 0 END)=1
      AND MAX(CASE WHEN recorded_at=newest THEN JSON_VALUE(payload,'$.status') END) IS NOT NULL
      AND COALESCE(MAX(CASE WHEN recorded_at=newest THEN calls END),-1)=COALESCE(MAX(calls),-1)
      AND COALESCE(MAX(CASE WHEN recorded_at=newest THEN spend END),-1)=COALESCE(MAX(spend),-1)
)
INSERT INTO dbo.search_run_archive(row_key,search_id,recorded_at,payload,disposition)
SELECT r.row_key,r.search_id,r.recorded_at,r.payload,
    CASE WHEN w.search_id IS NULL THEN 'ambiguous' ELSE 'superseded' END
FROM ranked r LEFT JOIN winners w ON w.search_id=r.search_id
WHERE r.copies>1 AND (w.search_id IS NULL OR r.recorded_at<r.newest)
    AND NOT EXISTS (SELECT 1 FROM dbo.search_run_archive a WHERE a.row_key=r.row_key);
DELETE FROM dbo.search_runs WHERE EXISTS (
    SELECT 1 FROM dbo.search_run_archive a WHERE a.row_key=search_runs.row_key
        AND a.search_id=search_runs.search_id AND a.recorded_at=search_runs.recorded_at
        AND a.payload=search_runs.payload
);
GO
-- One app row per search. A filtered index cannot read the payload, so rows outside
-- that rule (live runs, or no search ID) get a slot from their own unique key.
IF COL_LENGTH('dbo.search_runs','run_slot') IS NULL
    ALTER TABLE dbo.search_runs ADD run_slot AS CAST(CASE WHEN search_id IS NULL OR JSON_VALUE(payload,'$.kind')='live-run'
        THEN CONCAT('row:',row_key) ELSE CONCAT('search:',search_id) END AS varchar(140)) PERSISTED;
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.search_runs') AND name='ux_search_run_slot')
    CREATE UNIQUE INDEX ux_search_run_slot ON dbo.search_runs(run_slot);
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE object_id=OBJECT_ID('dbo.grade_results') AND name='ix_grade_results_search')
    CREATE INDEX ix_grade_results_search ON dbo.grade_results(search_id);
IF OBJECT_ID('dbo.search_revision','SO') IS NULL
    EXEC('CREATE SEQUENCE dbo.search_revision AS bigint START WITH 1 INCREMENT BY 1 NO CYCLE');
IF OBJECT_ID('dbo.cost_jobs','U') IS NULL
BEGIN
    CREATE TABLE dbo.cost_jobs (search_id varchar(128) NOT NULL PRIMARY KEY, generation rowversion);
    CREATE INDEX ix_cost_jobs_generation ON dbo.cost_jobs(generation);
    INSERT dbo.cost_jobs(search_id)
        SELECT search_id FROM dbo.search_runs WHERE search_id IS NOT NULL AND COALESCE(JSON_VALUE(payload,'$.kind'),'')<>'live-run'
        UNION SELECT search_id FROM dbo.grade_results WHERE search_id IS NOT NULL;
END;
GO
-- A continuation can omit earlier candidates. Only display decisions from
-- the chosen revision, with the original key join retained for legacy runs.
ALTER VIEW dbo.deal_audit AS
SELECT r.search_id, r.recorded_at,
    JSON_VALUE(r.payload,'$.query') query_text, JSON_VALUE(r.payload,'$.host') environment,
    JSON_VALUE(r.payload,'$.status') outcome, JSON_VALUE(r.payload,'$.reviewed') reviewed,
    JSON_VALUE(r.payload,'$.ebayCalls') ebay_calls, JSON_VALUE(r.payload,'$.costUsd') cost_usd,
    JSON_QUERY(r.payload,'$.timing') review_timing_ms, JSON_QUERY(r.payload,'$.slots') raw_review_slots,
    d.item_id, TRY_CONVERT(int,JSON_VALUE(d.payload,'$.rank')) pick_rank,
    JSON_VALUE(d.payload,'$.reason') reason, JSON_VALUE(d.payload,'$.grade') psa,
    JSON_VALUE(d.payload,'$.cgcGrade') cgc, JSON_VALUE(d.payload,'$.condition') condition_label,
    ROW_NUMBER() OVER (PARTITION BY r.row_key, JSON_VALUE(d.payload,'$.reason')
        ORDER BY TRY_CONVERT(int,JSON_VALUE(d.payload,'$.rank')), TRY_CONVERT(float,JSON_VALUE(d.payload,'$.grade')) DESC, d.item_id) bucket_rank
FROM dbo.search_runs r LEFT JOIN dbo.search_decisions d
ON d.search_id=r.search_id AND JSON_VALUE(d.payload,'$.run')=r.row_key
AND COALESCE(JSON_VALUE(d.payload,'$.revision'),'0')=COALESCE(JSON_VALUE(r.payload,'$.revision'),'0');
