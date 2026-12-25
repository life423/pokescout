-- Every daily Movers scan in full, one compressed row a day, kept for good. The same bytes as the site's own
-- file for that day. A 'price-history' row holds only the Near Mint prices, for a day whose full scan wasn't kept.
CREATE TABLE dbo.movers_scans (
    day date NOT NULL CONSTRAINT pk_movers_scans PRIMARY KEY,
    source varchar(16) NOT NULL CHECK (source IN ('scan', 'price-history')),
    row_count int NOT NULL,
    scan_gz varbinary(max) NOT NULL,
    recorded_at datetime2(3) NOT NULL CONSTRAINT df_movers_scans DEFAULT SYSUTCDATETIME()
);
