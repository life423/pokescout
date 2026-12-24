-- Each person's own past Find, Check value and Flip results, kept until they remove them.
CREATE TABLE dbo.saved_searches (
    owner_id char(64) NOT NULL,
    search_id uniqueidentifier NOT NULL,
    kind varchar(8) NOT NULL CHECK (kind IN ('find', 'value', 'flip')),
    searched_at datetime2(3) NOT NULL,
    search_text nvarchar(400) NOT NULL,
    entry_json nvarchar(max) NOT NULL CHECK (ISJSON(entry_json) = 1),
    result_gz varbinary(max) NOT NULL,
    CONSTRAINT pk_saved_searches PRIMARY KEY (owner_id, search_id)
);
CREATE INDEX ix_saved_searches_time ON dbo.saved_searches(owner_id, searched_at DESC);
-- The eBay copies in those results, one row each, so an eBay account deletion removes a seller's copies.
CREATE TABLE dbo.saved_search_copies (
    owner_id char(64) NOT NULL,
    search_id uniqueidentifier NOT NULL,
    position int NOT NULL,
    seller_key char(64) NOT NULL,
    -- When eBay was read: a copy is shown for six hours after that, then deleted.
    read_at datetime2(3) NOT NULL,
    copy_json nvarchar(max) NOT NULL CHECK (ISJSON(copy_json) = 1),
    CONSTRAINT pk_saved_search_copies PRIMARY KEY (owner_id, search_id, position),
    CONSTRAINT fk_saved_search_copies FOREIGN KEY (owner_id, search_id) REFERENCES dbo.saved_searches(owner_id, search_id) ON DELETE CASCADE
);
CREATE INDEX ix_saved_search_copies_read ON dbo.saved_search_copies(read_at);
CREATE INDEX ix_saved_search_copies_seller ON dbo.saved_search_copies(seller_key);
