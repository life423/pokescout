-- Sold sales for each catalog printing, one row per sale on its source (eBay through
-- PKMNPrices today). Money is whole cents. raw_json keeps the source's record as sent.
CREATE TABLE dbo.sold_sales (
    id BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_sold_sales PRIMARY KEY,
    printing_id NVARCHAR(128) NOT NULL,
    source NVARCHAR(32) NOT NULL,
    source_sale_id NVARCHAR(128) NOT NULL,
    title NVARCHAR(500) NOT NULL,
    price_cents INT NOT NULL CONSTRAINT ck_sold_sales_price CHECK (price_cents >= 0),
    shipping_cents INT NULL CONSTRAINT ck_sold_sales_shipping CHECK (shipping_cents IS NULL OR shipping_cents >= 0),
    currency CHAR(3) NOT NULL CONSTRAINT df_sold_sales_currency DEFAULT 'USD',
    sold_at DATETIME2(0) NOT NULL,
    is_slab BIT NULL,
    grader NVARCHAR(16) NULL,
    grade DECIMAL(3, 1) NULL CONSTRAINT ck_sold_sales_grade CHECK (grade IS NULL OR (grade >= 0 AND grade <= 10)),
    condition_label VARCHAR(3) NULL CONSTRAINT ck_sold_sales_condition CHECK (condition_label IN ('NM', 'LP', 'MP', 'HP', 'DMG')),
    condition_source NVARCHAR(32) NULL,
    excluded_reason NVARCHAR(200) NULL,
    raw_json NVARCHAR(MAX) NULL CONSTRAINT ck_sold_sales_raw_json CHECK (raw_json IS NULL OR ISJSON(raw_json) = 1),
    created_at DATETIME2(3) NOT NULL CONSTRAINT df_sold_sales_created_at DEFAULT SYSUTCDATETIME(),
    updated_at DATETIME2(3) NOT NULL CONSTRAINT df_sold_sales_updated_at DEFAULT SYSUTCDATETIME(),
    CONSTRAINT uq_sold_sales_source_sale UNIQUE (source, source_sale_id)
);
GO
CREATE INDEX ix_sold_sales_printing_sold_at ON dbo.sold_sales (printing_id, sold_at DESC);
GO
-- Cached reads of one sale (its printing, slab versus raw and condition), so a sale
-- is never sent to a model twice. Keyed by the sale's source id, so a read can be
-- saved before or without the sale row.
CREATE TABLE dbo.sale_checks (
    id BIGINT IDENTITY(1, 1) NOT NULL CONSTRAINT pk_sale_checks PRIMARY KEY,
    source NVARCHAR(32) NOT NULL,
    source_sale_id NVARCHAR(128) NOT NULL,
    check_kind VARCHAR(16) NOT NULL CONSTRAINT ck_sale_checks_kind CHECK (check_kind IN ('printing', 'condition')),
    model NVARCHAR(64) NULL,
    result_json NVARCHAR(MAX) NOT NULL CONSTRAINT ck_sale_checks_result_json CHECK (ISJSON(result_json) = 1),
    created_at DATETIME2(3) NOT NULL CONSTRAINT df_sale_checks_created_at DEFAULT SYSUTCDATETIME(),
    CONSTRAINT uq_sale_checks_sale_kind UNIQUE (source, source_sale_id, check_kind)
);
