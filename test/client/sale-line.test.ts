import assert from "node:assert/strict";
import test from "node:test";
import { rollingMedian } from "../../client/src/components/value/sale-line.ts";

const TODAY = "2026-12-23";
const at = (date: string, line: ReturnType<typeof rollingMedian>["line"]) => line.find(point => point.date === date);

test("one newer sale does not become the whole eBay line when the older ones pass 90 days", () => {
    const summer = Array.from({ length: 6 }, (_, index) => ({ date: `2026-09-0${index + 1}`, price: 20 + index, count: 3 }));
    const { line } = rollingMedian([...summer, { date: "2026-10-02", price: 72, count: 1 }], "2026-09-24", TODAY);
    assert.ok(line.every(point => point.price < 26), "the line stays near the ten newest sales");
    assert.deepEqual(at(TODAY, line), { date: TODAY, price: 24, count: 10, latest: true });
    assert.equal(at("2026-10-10", line)!.window, 60);
});

test("a run of new sales still moves the line, and a card with few sales uses them all", () => {
    const old = [{ date: "2026-09-01", price: 20, count: 12 }], risen = [{ date: "2026-12-10", price: 70, count: 6 }];
    assert.equal(at(TODAY, rollingMedian([...old, ...risen], "2026-09-24", TODAY).line)!.price, 20, "twelve sales on one day are one reading");
    assert.equal(at(TODAY, rollingMedian([...old, { ...risen[0]!, count: 10 }], "2026-09-24", TODAY).line)!.price, 70);
    assert.deepEqual(at(TODAY, rollingMedian([{ date: "2026-12-01", price: 30, count: 2 }], "2026-11-23", TODAY).line), { date: TODAY, price: 30, count: 2, window: 90 });
});
