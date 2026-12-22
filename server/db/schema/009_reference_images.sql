-- Display-only, independently approved catalog fronts. No source files or personal metadata.
IF SCHEMA_ID(N'catalog') IS NULL EXEC(N'CREATE SCHEMA catalog AUTHORIZATION dbo');
GO
CREATE TABLE catalog.reference_images (
    image_sha char(64) NOT NULL PRIMARY KEY,
    catalog_id varchar(40) NOT NULL,
    lang varchar(5) NOT NULL CHECK (lang = 'en'),
    card_name nvarchar(120) NOT NULL,
    set_name nvarchar(120) NOT NULL,
    collector_number varchar(24) NOT NULL,
    edition varchar(20) NOT NULL CHECK (edition IN ('first-edition','unlimited','shadowless')),
    finish varchar(16) NOT NULL CHECK (finish IN ('non-holo','holo','reverse-holo')),
    width int NOT NULL CHECK (width BETWEEN 200 AND 1600),
    height int NOT NULL CHECK (height BETWEEN 280 AND 2200),
    webp varbinary(max) NOT NULL CHECK (DATALENGTH(webp) BETWEEN 32 AND 2097152),
    original_sha char(64) NOT NULL,
    permission varchar(32) NOT NULL CHECK (permission IN ('owner-approved','licensed')),
    approved_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    revoked_at datetime2(3) NULL,
    CONSTRAINT ck_catalog_digest CHECK (image_sha = LOWER(CONVERT(char(64),HASHBYTES('SHA2_256',webp),2)))
);
GO
CREATE UNIQUE INDEX ux_catalog_active_printing
    ON catalog.reference_images (catalog_id,lang,edition,finish) WHERE revoked_at IS NULL;
