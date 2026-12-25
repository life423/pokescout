-- eBay copies from an earlier save of the same search. Saving it again shows the newest ones; these stay as collected data.
-- Only the person's own Remove or an eBay account deletion clears them, so there is no key back to saved_searches.
CREATE TABLE dbo.saved_search_replaced_copies (
    id bigint IDENTITY(1,1) NOT NULL CONSTRAINT pk_saved_search_replaced_copies PRIMARY KEY,
    owner_id char(64) NOT NULL,
    search_id uniqueidentifier NOT NULL,
    position int NOT NULL,
    seller_key char(64) NOT NULL,
    read_at datetime2(3) NOT NULL,
    replaced_at datetime2(3) NOT NULL CONSTRAINT df_saved_search_replaced_copies DEFAULT SYSUTCDATETIME(),
    copy_json nvarchar(max) NOT NULL CHECK (ISJSON(copy_json) = 1)
);
CREATE INDEX ix_saved_search_replaced_copies_search ON dbo.saved_search_replaced_copies(owner_id, search_id);
CREATE INDEX ix_saved_search_replaced_copies_seller ON dbo.saved_search_replaced_copies(seller_key);
