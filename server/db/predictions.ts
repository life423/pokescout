import type { AuctionSighting, AuctionSnapshot } from "../auctions/snapshots.ts";
import type { PrintingSale } from "../auctions/closing-share.ts";
import type { Seller } from "../../shared/types.ts";
import { digest, observe, sellerKey } from "./observations.ts";
import { dbSettings } from "./config.ts";
import { getPool } from "./pool.ts";
import { startDatabase } from "./index.ts";

export function recordPrediction(search: string, catalogId: string, owner: Seller | null, sighting: AuctionSighting) {
    observe(() => {
        const seller = sellerKey(owner);
        if (!seller) return [];
        const { itemId, scope, grade, predicted, soldValue, range, method, features } = sighting;
        return { table: "auction_predictions", key: digest(search + ":" + itemId), search, seller, item: itemId,
            data: { catalogId, scope, grade, predicted, soldValue, range, method, features } };
    });
}

// Tomorrow's fit scores only the first forecast for each item. Every subsequent
// forecast stays inspectable, without overweighting frequently viewed auctions.
export async function trainingSnapshots(): Promise<AuctionSnapshot[]> {
    const settings = dbSettings();
    if (!settings || !await startDatabase()) return [];
    const result = await (await getPool(settings)).request().query(`
        WITH ranked AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY item_id ORDER BY recorded_at,row_key) n
            FROM dbo.prediction_results)
        SELECT item_id,payload,recorded_at,price_cents,sold_at FROM ranked WHERE n=1 AND sold_at IS NOT NULL`);
    return result.recordset.map(row => ({
        ...JSON.parse(row.payload), itemId: row.item_id, seenAt: row.recorded_at.toISOString(), sightings: 1,
        status: "settled", final: { price: row.price_cents / 100, soldOn: row.sold_at.toISOString().slice(0, 10), saleType: "auction" },
    }));
}

/** Every saved USD sale of the last 180 days whose printing had an auction in the last 90. What a card was worth before an auction needs its older sales too. */
export const AUCTIONED_SALES = `
    SELECT printing_id, raw_json FROM dbo.sold_sales
    WHERE source='pkmnprices' AND currency='USD' AND price_cents>0 AND raw_json IS NOT NULL
      AND sold_at>=DATEADD(day,-180,SYSUTCDATETIME()) AND printing_id LIKE '%:%'
      AND printing_id IN (SELECT printing_id FROM dbo.sold_sales
          WHERE source='pkmnprices' AND sale_type='auction' AND sold_at>=DATEADD(day,-90,SYSUTCDATETIME()))`;
export async function auctionedPrintingSales(): Promise<PrintingSale[]> {
    const settings = dbSettings();
    if (!settings || !await startDatabase()) return [];
    const result = await (await getPool(settings)).request().query<{ printing_id: string; raw_json: string }>(AUCTIONED_SALES);
    return result.recordset.map(row => ({ printing: row.printing_id, sale: JSON.parse(row.raw_json) }));
}
