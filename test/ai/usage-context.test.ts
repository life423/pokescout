import { test } from "node:test";
import assert from "node:assert/strict";
import { getAiUsageContext, getBudgetContext, withAiUsageContext } from "../../server/ai/usage-context.ts";

test("the raw-search limits only tighten: nested work can't turn them off", () => {
    const searchId = "0b0c7e8f-1d2e-4f3a-9b8c-7d6e5f4a3b2c";
    withAiUsageContext({ searchId, rawSearch: true }, () => {
        withAiUsageContext({ searchId, listingId: "v1|1|0", rawSearch: false }, () => {
            assert.equal(getAiUsageContext().rawSearch, true);
            assert.deepEqual(getBudgetContext(), { searchId, listingId: "v1|1|0", rawSearch: true });
        });
    });
    // Outside a raw scope, a graded search stays graded and a raw one raw.
    withAiUsageContext({ searchId, rawSearch: false }, () => assert.equal(getAiUsageContext().rawSearch, false));
    withAiUsageContext({ searchId }, () => withAiUsageContext({ rawSearch: true }, () => assert.equal(getAiUsageContext().rawSearch, true)));
    withAiUsageContext({ searchId }, () => assert.equal(getAiUsageContext().rawSearch, undefined));
});
