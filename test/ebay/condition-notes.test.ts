import "../fixtures/isolated-data.ts";
import { test } from "../fixtures/search-context.ts";
import assert from "node:assert/strict";
import { getListingDetails, listingCacheKey } from "../../server/ebay/listings.ts";
import { sellerDisclosesCardCrease } from "../../server/ebay/card-damage.ts";
import { readCache, writeCache } from "../../server/lib/cache.ts";
import { withoutConditionSpecifics } from "../../shared/condition-wording.ts";
import { offlineEbayCredentials, offlineBrowseLimits } from "../fixtures/ebay-credentials.ts";

const PLAYED = "Moderately played (Very good)", POOR = "Heavily played (Poor)";
/** eBay's condition field as each site writes it, with the flaws it lists under every card of that condition. */
const stock: [field: string, value: string, english: string, flaws: string[]][] = [
    ["Card Condition", "Moderately played (Very good)", PLAYED, ["Moderate creasing", "Moderate to heavy edge chipping", "Rounding and soft corner", "Moderate discoloration"]],
    ["Condizione della carta", "Moderately Played (Very Good)", PLAYED, ["Leggera sgualcitura", "Sbeccatura sul bordo da leggera a evidente", "Angoli arrotondati e molli", "Leggera scoloritura"]],
    ["Condizione della carta", "Heavily Played (Poor)", POOR, ["Forte sgualcitura", "Leggera scoloritura", "Forte usura dei bordi", "Molto usurata e con angoli arrotondati"]],
    ["Condizione della carta", "Near Mint o migliore", "Near mint or better", ["Lievi segni di usura sugli angoli e sui bordi"]],
    ["Kartenzustand", "Gebraucht (Sehr gut/Very Good)", PLAYED, ["Leichte Knicke", "Leichte bis schwere Kerben an den Rändern", "Abgerundete und weiche Ecken", "Leichte Verfärbungen"]],
    ["Kartenzustand", "Leicht bespielt (Exzellent/Excellent)", "Lightly played (Excellent)", ["Leichte Kratzer auf der Oberfläche", "Ausgefranste Ecken"]],
    ["État de la carte", "Heavily Played/Poor (très abîmée)", POOR, ["De nombreux plis", "Légère décoloration"]],
    // A site whose words we have never seen.
    ["Estado de la carta", "Con uso moderado", "", ["Pliegues moderados"]],
];
const page = (id: string, [name, content, , additionalInfo]: typeof stock[number], extra = {}) => ({ itemId: id, title: "Houndoom H11/H32 Skyridge Holo", itemWebUrl: "https://www.ebay.com/itm/123456789012",
    buyingOptions: ["FIXED_PRICE"], price: { value: "40", currency: "USD" }, conditionId: "4000", image: { imageUrl: "https://i.ebayimg.com/images/g/offline/s-l225.jpg" },
    conditionDescriptors: [{ name, values: [{ content, additionalInfo }] }], ...extra });

test("eBay's stock condition text never counts as the seller's words, in any language", async t => {
    offlineEbayCredentials(t);
    let answer: unknown, calls = 0;
    t.mock.method(globalThis, "fetch", async (url: unknown) => {
        if (String(url).includes("developer/analytics/")) return offlineBrowseLimits();
        if (String(url).includes("oauth2/token")) return Response.json({ access_token: "offline", expires_in: 3600 });
        calls++;
        return Response.json(answer);
    });
    for (const [index, row] of stock.entries()) {
        answer = page("stock-" + index, row);
        const details = await getListingDetails("stock-" + index, { maxAgeHours: 0 });
        assert.deepEqual(details.conditionNotes, [], row[1]);
        assert.equal(details.cardCondition, row[2] || null, row[1]);
        if (row[2]) assert.deepEqual(withoutConditionSpecifics(details.aspects), {}, "the seller's condition stays out of AI requests");
    }

    // Magikarp 860265023344, December 26: the best pick's card said "Seller listed: Nicht bewertet".
    answer = page("state", stock[4]!, { condition: "Nicht bewertet" });
    assert.equal((await getListingDetails("state", { maxAgeHours: 0 })).condition, "Ungraded");

    // The same words from the seller still count.
    answer = page("own-words", stock[1]!, { conditionDescription: "Leggera sgualcitura" });
    const own = await getListingDetails("own-words", { maxAgeHours: 0 });
    assert.deepEqual(own.conditionNotes, ["Seller description: Leggera sgualcitura"]);
    assert.equal(sellerDisclosesCardCrease(own.conditionNotes), true);

    // A page saved with the stock text is read again, and one that can't be read again loses only that text.
    const key = listingCacheKey("own-words"), saved = { ...own, conditionNotes: [...stock[1]![3], ...own.conditionNotes] };
    await writeCache(key, saved);
    const before = calls;
    assert.deepEqual((await getListingDetails("own-words", { allowEndedCache: true })).conditionNotes, own.conditionNotes);
    assert.equal(calls, before);
    assert.deepEqual((await getListingDetails("own-words")).conditionNotes, own.conditionNotes);
    assert.equal(calls, before + 1);
    assert.deepEqual((await readCache<typeof own>(key, 1))?.conditionNotes, own.conditionNotes);
});
