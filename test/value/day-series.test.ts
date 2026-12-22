import assert from "node:assert/strict";
import { test } from "node:test";
import { daySeries, dayObservation, type DayReader } from "../../server/value/daily-estimate.ts";
import type { CardPrinting } from "../../shared/market-value.ts";

const card: CardPrinting = { catalogId: "pkmnprices-99", cardId: 99, name: "Sample", set: "Example", number: "4/102",
    variant: "Holofoil", edition: "unlimited", finish: "holo", image: null };
const day = "2026-12-22";
const yesterday = "2026-12-21";

test("observations are keyed by model, UTC day, exact printing and condition, with no listing fields", () => {
    const row = dayObservation(card, "LP", day, 51);
    assert.equal(row.table, "value_snapshots");
    assert.equal(row.key, dayObservation(card, "LP", day, 75).key);
    assert.notEqual(row.key, dayObservation(card, "LP", yesterday, 51).key);
    assert.notEqual(row.key, dayObservation(card, "HP", day, 51).key);
    for (const delta of [{edition:"first-edition"} as const, {finish:"non-holo"} as const, {variant:"Reverse"}, {catalogId:"other"}])
        assert.notEqual(row.key, dayObservation({...card,...delta}, "LP", day, 51).key);
    assert.deepEqual(Object.keys(row).sort(), ["data", "key", "table"]);
    assert.deepEqual(Object.keys(row.data).sort(), ["date","kind","price","version"]);
});

test("read only dated snapshots for the requested series, even when a later lookup sees new sales", async () => {
    const rows = [dayObservation(card, "LP", yesterday, 10), dayObservation(card, "LP", "2026-12-17", 9),
        dayObservation(card, "LP", "2026-12-23", 400), dayObservation(card, "LP", day, 40),
        dayObservation(card, "NM", yesterday, 200), dayObservation({...card,edition:"first-edition"}, "LP", yesterday, 300),
        dayObservation(card, "LP", "2026-12-18", 0), dayObservation(card, "LP", "2026-12-15", -88)];
    const read: DayReader = async keys => {
        assert.equal(new Set(keys).size, 366);
        return rows;
    };
    assert.deepEqual(await daySeries(card, "LP", day, 30, read), [
        {date:"2026-12-17", price:9, evidence:"sales"}, {date:yesterday, price:10, evidence:"sales"}, {date:day, price:30, evidence:"sales"}
    ]);
    assert.deepEqual(await daySeries(card, "LP", day, null, read), [
        {date:"2026-12-17", price:9, evidence:"sales"}, {date:yesterday, price:10, evidence:"sales"}, {date:day, price:40, evidence:"sales"}
    ]);
});

test("missing or sleeping history cannot take away today's estimate or stall the page", async () => {
    for (const read of [async () => { throw Error("offline"); }, () => new Promise<never>(() => {})]) {
        assert.deepEqual(await daySeries(card, "LP", day, 20, read), [{date:day, price:20, evidence:"sales"}]);
    }
});

test("carry the sale count and date only from a valid closed-day observation", async () => {
    const basis = { salesUsed: 2, lastSale: "2026-12-17" };
    const rows = [dayObservation(card, "LP", yesterday, 12, basis),
        dayObservation(card, "LP", "2026-12-16", 8, basis),
        dayObservation(card, "LP", "2026-12-17", 9, basis),
        dayObservation(card, "LP", "2026-12-18", 11, { ...basis, salesUsed: 0 })];
    assert.deepEqual(await daySeries(card, "LP", day, null, async () => rows),
        [{ date: yesterday, price: 12, evidence: "sales", ...basis }]);
});

test("a stalled history reader receives cancellation when the display deadline expires", async () => {
    let cancelled = false;
    const reader: DayReader = async (_, signal) => new Promise(resolve => {
        signal.addEventListener("abort", () => { cancelled = true; resolve([]); }, { once: true });
    });
    assert.deepEqual(await daySeries(card, "LP", day, null, reader), []);
    assert.equal(cancelled, true);
});
