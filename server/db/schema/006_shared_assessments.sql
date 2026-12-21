-- Immutable public model readings. The request is represented only by hashes.
CREATE TABLE dbo.shared_assessments (
    row_key char(64) NOT NULL PRIMARY KEY,
    recorded_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    search_id varchar(128) NULL,
    item_id varchar(120) NOT NULL,
    seller_key char(64) NOT NULL,
    payload nvarchar(max) NOT NULL CHECK (ISJSON(payload)=1)
);
CREATE INDEX ix_assessment_seller ON dbo.shared_assessments(seller_key);
GO
ALTER TABLE dbo.listing_verdicts ADD photo_hash AS CONVERT(char(64),JSON_VALUE(payload,'$.photoHash')) PERSISTED;
GO
CREATE INDEX ix_verdict_photos ON dbo.listing_verdicts(item_id,photo_hash);
