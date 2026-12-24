import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createHistoryStore, daysBefore, HISTORY_DAYS, marketDay, recordDay, rowHistory, type PriceHistory } from "../../server/movers/history.ts";
import type { Candidate } from "../../server/movers/rank.ts";
import type { MoverRow } from "../../shared/movers/types.ts";

const candidate = (tcgplayerId: string, price: number, printing = "Holofoil"): Candidate =>
    ({ market: {}, base: { tcgplayerId, name: "Card", set: "Set", number: "1/2", printing, price, sales7d: 5, sales30d: 9 } });
const row = (price: number, moves: MoverRow["moves"]): MoverRow =>
    ({ tcgplayerId: "7", name: "Card", set: "Set", number: "1/2", printing: "Holofoil", price, previousPrice: price, changePct: 1, changeUsd: 1, sales7d: 5, sales30d: 9, moves });

test("each scan records a day of prices, replaces a rerun day and keeps 31 days", () => {
    let history: PriceHistory = { version: 1, days: [], prices: {} };
    history = recordDay(history, "2026-12-01", [candidate("1", 20), candidate("2", 30)]);
    history = recordDay(history, "2026-12-02", [candidate("1", 22)]);
    history = recordDay(history, "2026-12-02", [candidate("1", 23)]);
    assert.deepEqual(history.days, ["2026-12-01", "2026-12-02"]);
    assert.deepEqual(history.prices["1|holofoil"], [20, 23]);
    assert.deepEqual(history.prices["2|holofoil"], [30, null]);
    for (let i = 3; i <= 40; i++) history = recordDay(history, daysBefore("2026-12-01", 1 - i), [candidate("1", i)]);
    assert.equal(history.days.at(-1), "2027-01-09");
    assert.equal(history.days.length, HISTORY_DAYS);
    assert.equal(history.prices["2|holofoil"], undefined, "a card with no price left in 31 days is dropped");
});

test("a row's line holds stored prices, the window starts its changes imply, and today's price", () => {
    const today = "2026-12-21";
    const history: PriceHistory = { version: 1, days: ["2026-12-18", "2026-12-20"], prices: { "7|holofoil": [41, 44] } };
    const line = rowHistory(row(50, { "24h": 25, "7d": 100, "30d": 150 }), history, today);
    assert.equal(line.start, daysBefore(today, 30));
    assert.equal(line.prices.length, 31);
    assert.equal(line.prices[0], 20, "30 days back: 50 / 2.5");
    assert.equal(line.prices[23], 25, "7 days back: 50 / 2");
    assert.equal(line.prices[27], 41, "a stored day");
    assert.equal(line.prices[29], 44, "a stored day wins over the 24-hour start");
    assert.equal(line.prices[30], 50);
    assert.equal(line.prices.filter(p => p !== null).length, 5);
});

test("history.json survives a round trip and a damaged file reads as empty", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "movers-history-"));
    const store = createHistoryStore(dir);
    assert.deepEqual(await store.load(), { version: 1, days: [], prices: {} });
    const doc: PriceHistory = { version: 1, days: ["2026-12-20"], prices: { "1|holofoil": [12.5] } };
    await store.save(doc);
    assert.deepEqual(await store.load(), doc);
    await fs.writeFile(path.join(dir, "history.json"), "{not json");
    assert.deepEqual(await store.load(), { version: 1, days: [], prices: {} });
});

test("the market's day uses saved prices, by price band, and leaves out days without a scan", () => {
    const history: PriceHistory = { version: 1, days: ["2026-12-14", "2026-12-20", "2026-12-21"], prices: {
        "1|holofoil": [40, null, 50], "2|holofoil": [50, 50, 40], "3|holofoil": [200, 200, 200], "4|holofoil": [null, null, 900],
        // Rose from just over the scan's floor: its fall would have gone unseen, so neither counts.
        "5|holofoil": [21, 21, 35],
    } };
    const { day, moves } = marketDay(history, "2026-12-21");
    assert.equal(day, "2026-12-21");
    assert.deepEqual(Object.keys(moves), ["1", "7"], "nothing was saved 30 days back");
    assert.deepEqual(moves["7"], {
        all: { cards: 3, up: 1, down: 1, low: -10, middle: 0, high: 12.5 },
        "30-100": { cards: 2, up: 1, down: 1, low: -8.75, middle: 2.5, high: 13.75 },
        "100-500": { cards: 1, up: 0, down: 0, low: 0, middle: 0, high: 0 },
    });
    assert.equal(moves["1"]!.all!.cards, 2);
    assert.deepEqual(marketDay(history, "2026-12-22").moves, {});
});
