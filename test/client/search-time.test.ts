import assert from "node:assert/strict";
import test from "node:test";
import { clockText, tookText } from "../../client/src/components/find/search-time.ts";

test("a search's time reads like a clock while it runs and in words once it is over", () => {
    assert.deepEqual([0, 48_900, 60_000, 187_000].map(clockText), ["0:00", "0:48", "1:00", "3:07"]);
    assert.deepEqual([200, 48_400, 119_800, 171_000, 180_000].map(tookText), ["1 second", "48 seconds", "2 min", "2 min 51 s", "3 min"]);
});
