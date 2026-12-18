// Rebuilds replay recordings from searches saved in the last seven days, so
// they can be replayed in pipeline mode without eBay. Reads only local saved
// data: each search's saved plan and the listing details eBay already returned.
// Run: npm run replay:import
import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../server/lib/paths.ts";
import { readCache } from "../server/lib/cache.ts";
import { listingCacheKey, type ListingDetails } from "../server/ebay/listings.ts";
import { withShippingDestination, configuredShippingZip } from "../server/ebay/shipping-destination.ts";
import { parseCardSearch, searchListingFromDetails } from "../server/search/card-search.ts";
import { recordingKey, searchRecordings } from "../server/search/search-recordings.ts";
import type { CardSearchResponse } from "../shared/card-search.ts";

const WEEK_HOURS = 7 * 24, directory = path.join(DATA_DIR, "price-cache");
const existing = new Set((await searchRecordings.list()).map(item => `${item.key}@${item.recordedAt}`));
let imported = 0, skipped = 0;
await withShippingDestination(async () => {
    for (const name of await fs.readdir(directory)) {
        if (!name.endsWith(".json")) continue;
        const raw = await fs.readFile(path.join(directory, name), "utf8");
        if (!raw.startsWith('{"key":"private-search-work:v1:') || raw.includes(':inventory"')) continue;
        const entry = JSON.parse(raw);
        const plan = await readCache(entry.key, WEEK_HOURS);
        if (!plan?.searchId || !Array.isArray(plan.identityCandidateIds)) continue;
        const criteria = parseCardSearch(plan.criteria), key = recordingKey(criteria);
        if (!key || existing.has(`${key}@${entry.savedAt}`)) { skipped++; continue; }
        const listings = [];
        for (const id of plan.identityCandidateIds as string[]) {
            const details = await readCache<ListingDetails>(listingCacheKey(id), WEEK_HOURS);
            if (details) listings.push(searchListingFromDetails(details, details.retrievedAt ?? entry.savedAt, [], criteria));
        }
        if (!listings.length || listings.length < plan.identityCandidateIds.length * 0.8) { skipped++; continue; }
        const result: CardSearchResponse = { mode: "comparison", searchId: plan.searchId, query: [criteria.name, criteria.number, criteria.set].filter(Boolean).join(" "),
            checkedAt: entry.savedAt, shippingDestination: configuredShippingZip(), totalFound: listings.length, searched: listings.length,
            detailChecks: 0, detailAttempts: 0, searchesCompleted: 1, searchesAttempted: 1, excluded: 0, verified: [], candidates: listings, best: null, notice: "",
            identityCandidateIds: listings.map(listing => listing.id) } as CardSearchResponse;
        await searchRecordings.save(plan.searchId, criteria, { batches: [result], result }, { job: { kind: "new" }, events: [] }, { imported: true, recordedAt: entry.savedAt });
        console.log(`Imported ${criteria.name} ${criteria.number || criteria.set} (${listings.length} listings, saved ${entry.savedAt})`);
        imported++;
    }
});
console.log(`${imported} search${imported === 1 ? "" : "es"} imported, ${skipped} skipped. Replay with: npm run search:replay -- pipeline`);
