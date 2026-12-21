CREATE TABLE dbo.catalog_photo_mismatches (
    photo_key char(64) NOT NULL PRIMARY KEY,
    detail_json nvarchar(max) NOT NULL CHECK (ISJSON(detail_json) = 1),
    seen_count bigint NOT NULL,
    first_seen datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    last_seen datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
);
CREATE INDEX ix_photo_mismatch_seen ON dbo.catalog_photo_mismatches(last_seen);
