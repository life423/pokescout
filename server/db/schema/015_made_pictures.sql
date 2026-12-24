-- Whether a picture is a scan of the real card, or was made by us from another edition's scan. Every picture so far is a scan.
IF COL_LENGTH(N'catalog.reference_images', N'origin') IS NULL
    ALTER TABLE catalog.reference_images ADD origin varchar(8) NOT NULL
        CONSTRAINT df_catalog_origin DEFAULT 'scan' CONSTRAINT ck_catalog_origin CHECK (origin IN ('scan','made'));
