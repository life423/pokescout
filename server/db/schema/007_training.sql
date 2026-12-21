-- Isolated offline dataset. The app has no runtime reader or writer here.
IF SCHEMA_ID(N'training') IS NULL EXEC(N'CREATE SCHEMA training AUTHORIZATION dbo');
GO
CREATE TABLE training.card_photos (
    source varchar(20) NOT NULL CHECK (source IN ('pair-export','single-export')),
    card char(4) NOT NULL CHECK (card NOT LIKE '%[^0-9]%'),
    side varchar(5) NOT NULL CHECK (side IN ('front','back')),
    image_sha char(64) NOT NULL UNIQUE,
    jpeg varbinary(max) NOT NULL CHECK (DATALENGTH(jpeg) > 0),
    identity_json nvarchar(512) NULL CHECK (ISJSON(identity_json) = 1),
    imported_at datetime2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    CONSTRAINT pk_training_card_photos PRIMARY KEY (source,card,side)
);
