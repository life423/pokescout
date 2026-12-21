-- Resolve outcomes from already saved PKMNPrices records, regardless of which
-- page next sees a sale. Do not persist auction terms in this projection.
ALTER TABLE dbo.sold_sales ADD marketplace_item AS CONVERT(varchar(32), JSON_VALUE(raw_json, '$.itemId')) PERSISTED;
GO
CREATE INDEX ix_paid_auction_item ON dbo.sold_sales(marketplace_item, sold_at) INCLUDE (source, price_cents, currency, printing_id);
GO
CREATE VIEW dbo.prediction_results AS
SELECT p.row_key, p.recorded_at, p.item_id, p.search_id, p.payload, outcome.sold_at, outcome.price_cents
FROM dbo.auction_predictions p OUTER APPLY (
    SELECT MIN(s.sold_at) sold_at, MIN(s.price_cents) price_cents
    FROM dbo.sold_sales s
    WHERE s.source='pkmnprices' AND s.sale_type='auction' AND s.currency='USD' AND s.price_cents>0
      AND s.marketplace_item=p.item_id
      AND (s.printing_id=JSON_VALUE(p.payload,'$.catalogId')
          OR s.printing_id LIKE JSON_VALUE(p.payload,'$.catalogId')+':%')
      AND s.sold_at>=DATEADD(day,-1,CONVERT(date,p.recorded_at))
      AND s.sold_at<DATEADD(day,2,CONVERT(date,p.recorded_at))
    HAVING COUNT(*)=1
) outcome;
