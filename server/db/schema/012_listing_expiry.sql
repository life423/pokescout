-- Seller-purgeable shared readings have no need for a marketplace ID.
ALTER TABLE dbo.shared_assessments ALTER COLUMN item_id varchar(120) NULL;
GO
-- Do not expose legacy links while the bounded cleanup catches up.
ALTER VIEW dbo.deal_audit AS
SELECT r.search_id, r.recorded_at,
    JSON_VALUE(r.payload,'$.query') query_text, JSON_VALUE(r.payload,'$.host') environment,
    JSON_VALUE(r.payload,'$.status') outcome, JSON_VALUE(r.payload,'$.reviewed') reviewed,
    JSON_VALUE(r.payload,'$.ebayCalls') ebay_calls, JSON_VALUE(r.payload,'$.costUsd') cost_usd,
    JSON_QUERY(r.payload,'$.timing') review_timing_ms, JSON_QUERY(r.payload,'$.slots') raw_review_slots,
    CAST(NULL AS varchar(120)) AS item_id, TRY_CONVERT(int,JSON_VALUE(d.payload,'$.rank')) pick_rank,
    JSON_VALUE(d.payload,'$.reason') reason, JSON_VALUE(d.payload,'$.grade') psa,
    JSON_VALUE(d.payload,'$.cgcGrade') cgc, JSON_VALUE(d.payload,'$.condition') condition_label,
    ROW_NUMBER() OVER (PARTITION BY r.row_key, JSON_VALUE(d.payload,'$.reason') ORDER BY d.row_key) bucket_rank
FROM dbo.search_runs r LEFT JOIN dbo.search_decisions d
ON d.item_id IS NULL AND d.search_id=r.search_id AND JSON_VALUE(d.payload,'$.run')=r.row_key
-- Same rule as 011: only decisions from the run's chosen revision.
AND COALESCE(JSON_VALUE(d.payload,'$.revision'),'0')=COALESCE(JSON_VALUE(r.payload,'$.revision'),'0');
GO
-- Records that every older row has been checked, so a restart need not read them all again.
CREATE TABLE dbo.listing_expiry_state (finished_at datetime2(3) NOT NULL PRIMARY KEY);
GO
-- No reliable active proof on legacy records. Rebuild from an allowlist, never
-- patch individual JSON paths. Each turn is independently retryable.
-- Find the rows first, without the writers' lock, because reading every payload can
-- take seconds. The lock then covers only the update of rows already found.
-- Findings from the live test runs were saved on request and are left alone.
CREATE PROCEDURE dbo.expire_listing_copies AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;
    DECLARE @status int, @changed int = 0;
    CREATE TABLE #decisions (row_key char(64) NOT NULL PRIMARY KEY);
    CREATE TABLE #verdicts (row_key char(64) NOT NULL PRIMARY KEY);
    CREATE TABLE #assessments (row_key char(64) NOT NULL PRIMARY KEY);

    -- Rows that still name an item are found through its index.
    INSERT #decisions SELECT TOP (256) row_key FROM dbo.search_decisions
        WHERE item_id IS NOT NULL AND COALESCE(JSON_VALUE(payload,'$.kind'),'')<>'live-finding';
    INSERT #verdicts SELECT TOP (256) row_key FROM dbo.listing_verdicts WHERE item_id IS NOT NULL;
    INSERT #assessments SELECT TOP (256) row_key FROM dbo.shared_assessments WHERE item_id IS NOT NULL;

    IF NOT EXISTS (SELECT 1 FROM dbo.listing_expiry_state)
        AND NOT EXISTS (SELECT 1 FROM #decisions) AND NOT EXISTS (SELECT 1 FROM #verdicts)
    BEGIN
        INSERT #decisions SELECT TOP (4096) d.row_key FROM dbo.search_decisions d
            WHERE COALESCE(JSON_VALUE(d.payload,'$.kind'),'')<>'live-finding' AND (JSON_VALUE(d.payload,'$.rank') IS NOT NULL
               OR JSON_VALUE(d.payload,'$.reason')='pick'
               OR EXISTS (SELECT 1 FROM OPENJSON(d.payload) j WHERE j.[type] IN (4,5) OR
                   j.[key] NOT IN ('catalogId','grade','pickFound','date','revision','run','rank','reason','cgcGrade','condition')));
        INSERT #verdicts SELECT TOP (4096) v.row_key FROM dbo.listing_verdicts v WHERE v.photo_hash IS NOT NULL
            OR EXISTS (SELECT 1 FROM OPENJSON(v.payload) j WHERE j.[type] IN (4,5) OR
                j.[key] NOT IN ('reviewStage','model','costUsd','verdict','printingStatus','catalogId','grade','cgcGrade','condition'));
        IF NOT EXISTS (SELECT 1 FROM #decisions) AND NOT EXISTS (SELECT 1 FROM #verdicts)
            INSERT dbo.listing_expiry_state(finished_at) VALUES(SYSUTCDATETIME());
    END;

    BEGIN TRANSACTION;
    EXEC @status = sys.sp_getapplock @Resource='observation_writes', @LockMode='Exclusive',
        @LockOwner='Transaction', @LockTimeout=5000;
    IF @status < 0 THROW 51001, 'Observation writer busy', 1;

    -- Each new key is random, so a row found above cannot be rebuilt twice.
    UPDATE d SET
        row_key=CONVERT(char(64), HASHBYTES('SHA2_256',CONVERT(binary(16),NEWID())),2),
        item_id=NULL, seller_key=NULL, search_id=NULL,
        recorded_at=CONVERT(date,d.recorded_at),
        payload=(SELECT TRY_CONVERT(decimal(4,1),JSON_VALUE(d.payload,'$.grade')) AS grade,
                 CONVERT(bit,CASE WHEN JSON_VALUE(d.payload,'$.reason')='pick' OR JSON_VALUE(d.payload,'$.pickFound')='true'
                     THEN 1 ELSE 0 END) AS pickFound,
                 CONVERT(char(10),d.recorded_at,23) AS [date],
                 COALESCE(JSON_VALUE(d.payload,'$.catalogId'),JSON_VALUE(r.payload,'$.printing.catalogId')) AS catalogId
                 FOR JSON PATH, INCLUDE_NULL_VALUES, WITHOUT_ARRAY_WRAPPER)
    FROM dbo.search_decisions d JOIN #decisions f ON f.row_key=d.row_key
    LEFT JOIN dbo.search_runs r ON r.row_key=CONVERT(char(64),JSON_VALUE(d.payload,'$.run'));
    SET @changed += @@ROWCOUNT;

    UPDATE v SET
        row_key=CONVERT(char(64), HASHBYTES('SHA2_256',CONVERT(binary(16),NEWID())),2),
        item_id=NULL, search_id=NULL, seller_key=NULL,
        payload=(SELECT TRY_CONVERT(decimal(4,1),JSON_VALUE(v.payload,'$.grade')) AS grade,
            TRY_CONVERT(decimal(4,1),JSON_VALUE(v.payload,'$.cgcGrade')) AS cgcGrade,
            TRY_CONVERT(decimal(18,9),JSON_VALUE(v.payload,'$.costUsd')) AS costUsd,
            JSON_VALUE(v.payload,'$.printing.catalogId') AS catalogId
            FOR JSON PATH, INCLUDE_NULL_VALUES, WITHOUT_ARRAY_WRAPPER)
    FROM dbo.listing_verdicts v JOIN #verdicts f ON f.row_key=v.row_key;
    SET @changed += @@ROWCOUNT;

    DELETE TOP (256) FROM dbo.ebay_listing_history;
    SET @changed += @@ROWCOUNT;
    -- Keep validated paid readings for reuse, with the seller erasure key.
    -- Reject any legacy answer that copied the ID into its text.
    DELETE a FROM dbo.shared_assessments a JOIN #assessments f ON f.row_key=a.row_key
    WHERE a.item_id IS NOT NULL AND CHARINDEX(PARSENAME(REPLACE(a.item_id,'|','.'),2),a.payload)>0;
    SET @changed += @@ROWCOUNT;
    UPDATE a SET item_id=NULL FROM dbo.shared_assessments a JOIN #assessments f ON f.row_key=a.row_key;
    SET @changed += @@ROWCOUNT;
    COMMIT;
    SELECT @changed AS changed;
END;
