-- Photos live in private file storage. A row keeps the photo's hash, details and file path,
-- and its bytes can be emptied once the stored file has been checked against the hash.
-- WITH NOCHECK: existing rows already passed these same rules, so don't reread every photo here.
ALTER TABLE media.photo_files DROP CONSTRAINT ck_media_photo_digest;
ALTER TABLE media.photo_files ALTER COLUMN image_bytes varbinary(max) NULL;
ALTER TABLE media.photo_files ADD blob_path varchar(90) NULL;
GO
ALTER TABLE media.photo_files WITH NOCHECK ADD CONSTRAINT ck_media_photo_digest CHECK
    (image_bytes IS NULL OR (image_sha = LOWER(CONVERT(char(64), HASHBYTES('SHA2_256', image_bytes), 2)) AND DATALENGTH(image_bytes) > 0));
-- An emptied row must name a file made from its own hash.
ALTER TABLE media.photo_files WITH NOCHECK ADD CONSTRAINT ck_media_photo_kept CHECK
    (image_bytes IS NOT NULL OR (blob_path IS NOT NULL AND blob_path LIKE 'media/' + image_sha + '.%'));
GO
-- The size rule on training photos was created without a name.
DECLARE @drop nvarchar(max) = N'';
SELECT @drop += N'ALTER TABLE training.card_photos DROP CONSTRAINT ' + QUOTENAME(c.name) + N';'
FROM sys.check_constraints c WHERE c.parent_object_id = OBJECT_ID(N'training.card_photos') AND c.definition LIKE N'%jpeg%';
EXEC sys.sp_executesql @drop;
ALTER TABLE training.card_photos ALTER COLUMN jpeg varbinary(max) NULL;
ALTER TABLE training.card_photos ADD blob_path varchar(90) NULL;
GO
ALTER TABLE training.card_photos WITH NOCHECK ADD CONSTRAINT ck_training_photo_size CHECK (jpeg IS NULL OR DATALENGTH(jpeg) > 0);
ALTER TABLE training.card_photos WITH NOCHECK ADD CONSTRAINT ck_training_photo_kept CHECK
    (jpeg IS NOT NULL OR (blob_path IS NOT NULL AND blob_path LIKE 'training/' + image_sha + '.%'));
GO
-- Older search history moves into checked, compressed files. A row leaves its table only
-- after its file has been read back. Sellers are listed so a deletion request reaches the files.
CREATE TABLE dbo.history_files (
    path varchar(120) NOT NULL PRIMARY KEY,
    table_name varchar(40) NOT NULL,
    day date NOT NULL,
    rows_count int NOT NULL,
    sha char(64) NOT NULL,
    ready bit NOT NULL DEFAULT 0,
    saved_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
);
CREATE INDEX ix_history_files_day ON dbo.history_files(table_name, day);
CREATE TABLE dbo.history_sellers (
    seller_key char(64) NOT NULL,
    path varchar(120) NOT NULL,
    PRIMARY KEY (seller_key, path)
);
-- The other history tables are already in time order.
CREATE INDEX ix_assessment_time ON dbo.shared_assessments(recorded_at);
