-- Private originals. A source can also refer to bytes already held in training.card_photos.
IF SCHEMA_ID(N'media') IS NULL EXEC(N'CREATE SCHEMA media AUTHORIZATION dbo');
GO
CREATE TABLE media.photo_files (
    image_sha char(64) NOT NULL PRIMARY KEY,
    mime varchar(30) NOT NULL,
    image_bytes varbinary(max) NOT NULL,
    imported_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT ck_media_photo_digest CHECK
        (image_sha = LOWER(CONVERT(char(64), HASHBYTES('SHA2_256', image_bytes), 2)) AND DATALENGTH(image_bytes) > 0)
);
GO
CREATE TABLE media.photo_sources (
    source_key char(64) NOT NULL PRIMARY KEY,
    image_sha char(64) NOT NULL,
    collection varchar(40) NOT NULL,
    relative_name nvarchar(900) NOT NULL,
    side varchar(12) NOT NULL,
    identity_json nvarchar(1500) NULL CHECK (ISJSON(identity_json) = 1),
    item_id varchar(120) NULL,
    imported_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME()
);
CREATE INDEX ix_media_photo_sources_digest ON media.photo_sources(image_sha);
CREATE INDEX ix_media_photo_sources_item ON media.photo_sources(item_id) WHERE item_id IS NOT NULL;
