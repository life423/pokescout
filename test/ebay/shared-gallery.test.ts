import "../fixtures/isolated-data.ts";
import assert from "node:assert/strict";
import { ambiguousGalleryIds, rememberSearchSummaries } from "../../server/ebay/listings.ts";
import { test } from "../fixtures/search-context.ts";

const id = (n: number) => `v1|${130000000000 + n}|0`;
const listing = (n: number, over = {}) => ({ itemId: id(n), title: "Blissey 2/64 Neo Revelation Holo", itemWebUrl: `https://www.ebay.com/itm/${130000000000 + n}`, condition: "Ungraded",
    buyingOptions: ["FIXED_PRICE"], price: { value: String(30 + n), currency: "USD" }, seller: { username: "one", feedbackPercentage: "100", feedbackScore: 900 },
    image: { imageUrl: "https://i.ebayimg.com/images/g/front/s-l500.jpg" }, additionalImages: [{ imageUrl: "https://i.ebayimg.com/images/g/back/s-l500.jpg" }], ...over });

for (const [name, other] of [["whose title says stock photo", { title: "Blissey 2/64 Holo (stock photo)" }], ["from another seller", { seller: { username: "two" } }]] as const)
    test(`two listings with one gallery show neither copy, the second ${name}`, async () => {
        await rememberSearchSummaries([listing(1), listing(2, other), listing(3, { image: { imageUrl: "https://i.ebayimg.com/images/g/third/s-l500.jpg" } })]);
        assert.deepEqual([...ambiguousGalleryIds()].sort(), [id(1), id(2)]);
    });

test("one card its seller listed twice is not doubtful once the search has settled which listing it opened", async () => {
    await rememberSearchSummaries([listing(1), listing(2)]);
    assert.deepEqual([...ambiguousGalleryIds()], []);
});
