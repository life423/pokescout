-- Payloads contain only projected fields. One stable key per observation,
-- with seller deletion fingerprints kept separately from application payloads.
CREATE TABLE dbo.seller_erasure (
    fingerprint char(64) NOT NULL PRIMARY KEY,
    received_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
);
CREATE TABLE dbo.grade_erasure (grade_key char(64) NOT NULL PRIMARY KEY);
GO
CREATE TABLE dbo.grade_results (
    row_key char(64) NOT NULL PRIMARY KEY NONCLUSTERED,
    recorded_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    search_id varchar(128) NULL,
    item_id varchar(120) NULL,
    seller_key char(64) NULL,
    payload nvarchar(max) NOT NULL CHECK (ISJSON(payload)=1)
);
CREATE CLUSTERED INDEX ix_grade_results_time ON dbo.grade_results(recorded_at);

GO
CREATE TABLE dbo.listing_verdicts (
    row_key char(64) NOT NULL PRIMARY KEY NONCLUSTERED,
    recorded_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    search_id varchar(128) NULL,
    item_id varchar(120) NULL,
    seller_key char(64) NULL,
    payload nvarchar(max) NOT NULL CHECK (ISJSON(payload)=1)
);
CREATE CLUSTERED INDEX ix_listing_verdicts_time ON dbo.listing_verdicts(recorded_at);
CREATE INDEX ix_listing_verdicts_seller ON dbo.listing_verdicts(seller_key);
CREATE INDEX ix_listing_verdicts_item ON dbo.listing_verdicts(item_id);
CREATE INDEX ix_listing_verdicts_search ON dbo.listing_verdicts(search_id);
GO
CREATE TABLE dbo.search_runs (
    row_key char(64) NOT NULL PRIMARY KEY NONCLUSTERED,
    recorded_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    search_id varchar(128) NULL,
    item_id varchar(120) NULL,
    seller_key char(64) NULL,
    payload nvarchar(max) NOT NULL CHECK (ISJSON(payload)=1)
);
CREATE CLUSTERED INDEX ix_search_runs_time ON dbo.search_runs(recorded_at);

CREATE INDEX ix_search_runs_search ON dbo.search_runs(search_id);
GO
CREATE TABLE dbo.search_decisions (
    row_key char(64) NOT NULL PRIMARY KEY NONCLUSTERED,
    recorded_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    search_id varchar(128) NULL,
    item_id varchar(120) NULL,
    seller_key char(64) NULL,
    payload nvarchar(max) NOT NULL CHECK (ISJSON(payload)=1)
);
CREATE CLUSTERED INDEX ix_search_decisions_time ON dbo.search_decisions(recorded_at);
CREATE INDEX ix_search_decisions_seller ON dbo.search_decisions(seller_key);
CREATE INDEX ix_search_decisions_item ON dbo.search_decisions(item_id);
CREATE INDEX ix_search_decisions_search ON dbo.search_decisions(search_id);
GO
CREATE TABLE dbo.catalog_photo_labels (
    row_key char(64) NOT NULL PRIMARY KEY NONCLUSTERED,
    recorded_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    search_id varchar(128) NULL,
    item_id varchar(120) NULL,
    seller_key char(64) NULL,
    payload nvarchar(max) NOT NULL CHECK (ISJSON(payload)=1)
);
CREATE CLUSTERED INDEX ix_catalog_photo_labels_time ON dbo.catalog_photo_labels(recorded_at);

GO
CREATE TABLE dbo.scan_identifications (
    row_key char(64) NOT NULL PRIMARY KEY NONCLUSTERED,
    recorded_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    search_id varchar(128) NULL,
    item_id varchar(120) NULL,
    seller_key char(64) NULL,
    payload nvarchar(max) NOT NULL CHECK (ISJSON(payload)=1)
);
CREATE CLUSTERED INDEX ix_scan_identifications_time ON dbo.scan_identifications(recorded_at);

GO
CREATE TABLE dbo.value_snapshots (
    row_key char(64) NOT NULL PRIMARY KEY NONCLUSTERED,
    recorded_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    search_id varchar(128) NULL,
    item_id varchar(120) NULL,
    seller_key char(64) NULL,
    payload nvarchar(max) NOT NULL CHECK (ISJSON(payload)=1)
);
CREATE CLUSTERED INDEX ix_value_snapshots_time ON dbo.value_snapshots(recorded_at);

GO
CREATE TABLE dbo.movers_daily (
    row_key char(64) NOT NULL PRIMARY KEY NONCLUSTERED,
    recorded_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    search_id varchar(128) NULL,
    item_id varchar(120) NULL,
    seller_key char(64) NULL,
    payload nvarchar(max) NOT NULL CHECK (ISJSON(payload)=1)
);
CREATE CLUSTERED INDEX ix_movers_daily_time ON dbo.movers_daily(recorded_at);

GO
CREATE TABLE dbo.auction_predictions (
    row_key char(64) NOT NULL PRIMARY KEY NONCLUSTERED,
    recorded_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    search_id varchar(128) NULL,
    item_id varchar(120) NULL,
    seller_key char(64) NULL,
    payload nvarchar(max) NOT NULL CHECK (ISJSON(payload)=1)
);
CREATE CLUSTERED INDEX ix_auction_predictions_time ON dbo.auction_predictions(recorded_at);
CREATE INDEX ix_auction_predictions_seller ON dbo.auction_predictions(seller_key);
CREATE INDEX ix_auction_predictions_item ON dbo.auction_predictions(item_id);
GO
CREATE TABLE dbo.ai_costs (
    row_key char(64) NOT NULL PRIMARY KEY NONCLUSTERED,
    recorded_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    search_id varchar(128) NULL,
    item_id varchar(120) NULL,
    seller_key char(64) NULL,
    payload nvarchar(max) NOT NULL CHECK (ISJSON(payload)=1)
);
CREATE CLUSTERED INDEX ix_ai_costs_time ON dbo.ai_costs(recorded_at);

CREATE INDEX ix_ai_costs_search ON dbo.ai_costs(search_id);
GO
CREATE TABLE dbo.ebay_listing_history (
    row_key char(64) NOT NULL PRIMARY KEY NONCLUSTERED,
    recorded_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    search_id varchar(128) NULL,
    item_id varchar(120) NULL,
    seller_key char(64) NULL,
    payload nvarchar(max) NOT NULL CHECK (ISJSON(payload)=1)
);
CREATE CLUSTERED INDEX ix_ebay_listing_history_time ON dbo.ebay_listing_history(recorded_at);
CREATE INDEX ix_ebay_listing_history_seller ON dbo.ebay_listing_history(seller_key);
CREATE INDEX ix_ebay_listing_history_item ON dbo.ebay_listing_history(item_id);
GO
ALTER TABLE dbo.sold_sales ADD sale_type AS CONVERT(nvarchar(40),JSON_VALUE(raw_json,'$.saleType'));
GO
CREATE TABLE dbo.observation_storage (
    measured_at datetime2(3) NOT NULL,
    table_name sysname NOT NULL,
    rows_count bigint NOT NULL,
    reserved_kb bigint NOT NULL,
    used_kb bigint NOT NULL,
    PRIMARY KEY (measured_at,table_name)
);
GO
CREATE VIEW dbo.deal_audit AS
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
ON d.search_id=r.search_id AND JSON_VALUE(d.payload,'$.run')=r.row_key;
