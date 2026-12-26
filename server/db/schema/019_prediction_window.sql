-- A search can look up to 10 days ahead (MAX_AUCTION_HOURS), but outcomes were matched only through the day after
-- the prediction, so forecasts for later auctions never settled. Match through the last day such an auction can
-- end, plus one for a sale dated a day late. An eBay item number names one listing, and it must still have one sale.
CREATE OR ALTER VIEW dbo.prediction_results AS
SELECT p.row_key, p.recorded_at, p.item_id, p.search_id, p.payload, outcome.sold_at, outcome.price_cents
FROM dbo.auction_predictions p OUTER APPLY (
    SELECT MIN(s.sold_at) sold_at, MIN(s.price_cents) price_cents
    FROM dbo.sold_sales s
    WHERE s.source='pkmnprices' AND s.sale_type='auction' AND s.currency='USD' AND s.price_cents>0
      AND s.marketplace_item=p.item_id
      AND (s.printing_id=JSON_VALUE(p.payload,'$.catalogId')
          OR s.printing_id LIKE JSON_VALUE(p.payload,'$.catalogId')+':%')
      AND s.sold_at>=DATEADD(day,-1,CONVERT(date,p.recorded_at))
      AND s.sold_at<DATEADD(day,12,CONVERT(date,p.recorded_at))
    HAVING COUNT(*)=1
) outcome;
