-- A day can be given more than the usual $30 (server/accounts/provider-budget.ts sets each day's limit).
-- This only moves the table's own safety ceiling, to $100. No saved day changes.
DECLARE @old sysname, @drop nvarchar(400);
SELECT @old = name FROM sys.check_constraints WHERE parent_object_id = OBJECT_ID('dbo.ai_daily_budget') AND definition LIKE '%allocated%';
IF @old IS NOT NULL AND @old <> 'ck_ai_daily_budget_allocated'
BEGIN
    SET @drop = N'ALTER TABLE dbo.ai_daily_budget DROP CONSTRAINT ' + QUOTENAME(@old);
    EXEC sp_executesql @drop;
END;
IF OBJECT_ID('dbo.ck_ai_daily_budget_allocated', 'C') IS NULL
    ALTER TABLE dbo.ai_daily_budget ADD CONSTRAINT ck_ai_daily_budget_allocated CHECK (allocated BETWEEN 0 AND 100000000000);
