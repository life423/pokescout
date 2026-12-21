-- One global allowance per Central calendar day. Units are billionths of USD.
CREATE TABLE dbo.ai_daily_budget (
    budget_day date NOT NULL PRIMARY KEY,
    allocated bigint NOT NULL CHECK (allocated BETWEEN 0 AND 30000000000)
);
