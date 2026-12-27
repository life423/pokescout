import assert from "node:assert/strict";
import test from "node:test";
import sql from "mssql";
import { changes, countPrices, importPrices, priceRows } from "../../scripts/justtcg-prices.ts";

const DAY = 86_400, start = Date.UTC(2026, 10, 1) / 1000;
let from = 0;
const raw = (id: string, price: number | null, more = {}) => ({ id, type: "raw", condition: "Near Mint", printing: "Holofoil", language: "English",
    markets: [{ currency: "EUR", price: 1 }, { currency: "USD", price, price_status: price ? "current" : "expired", last_price: 40, updated_at: start + 3 * DAY, periods: { "30d": { sales_count: 4 } },
        price_history: [{ t: start, p: 40 }, { t: start + DAY, p: 40 }, { t: start + 2 * DAY, p: 45.5 }].slice(from) }], ...more });
const card = (n: number, ...variants: object[]) => ({ id: "card-" + n, name: "Practice Card", number: `${n}/99`, set: { name: "Practice Set" }, external_ids: { tcgplayer: 1000 + n }, variants });
const slab = (id: string) => raw(id, 300, { type: "graded", condition: null, grading: { company: "PSA", grade: 9, grade_label: "Mint", qualifier: "OC" } });

test("a past price is kept only for the days it changed", () => {
    assert.deepEqual(changes([{ t: start + 2 * DAY, p: 5 }, { t: start, p: 4 }, { t: start + DAY, p: 4 }, { t: start + DAY + 60, p: 0 }]), [["2026-11-01", 4], ["2026-11-03", 5]]);
});

test("each English printing, condition and grade is one row, and an expired price stays marked", () => {
    const rows = priceRows([card(1, raw("a", null), slab("b"), raw("c", 9, { language: "Japanese" }), raw("box", 99, { condition: "Sealed" }), { id: "d", condition: "Damaged", printing: "Normal", markets: [{}] })] as never);
    assert.deepEqual(rows.map(row => [row.sourceId, row.condition, row.company, row.grade, row.qualifier, row.price, row.status, row.lastPrice]),
        [["a", "Near Mint", null, null, null, null, "expired", 40], ["b", null, "PSA", 9, "OC", 300, "current", 40]]);
    const [graded] = priceRows([card(1, { ...slab("b"), markets: [{ price: 300, updated_at: start, price_history: [] }] })] as never);
    assert.deepEqual(graded!.history, [["2026-11-01", 300]]);
    assert.deepEqual([rows[0]!.sales7, rows[0]!.sales30], [0, 4]);
});

// Needs a practice SQL Server on this computer, as in erase-deleted.test.ts.
const password = process.env.POKESCOUT_PRACTICE_SQL;
const open = (database: string) => new sql.ConnectionPool({ server: "127.0.0.1", port: 11433, user: "sa", password, database, pool: { min: 1, max: 1 }, options: { trustServerCertificate: true } }).connect();

test("the import carries on where it stopped, stops at a refusal and saves nothing twice", { skip: !password && "needs a practice SQL Server" }, async () => {
    const master = await open("master");
    await master.request().batch("IF DB_ID('practice_prices') IS NOT NULL BEGIN ALTER DATABASE practice_prices SET SINGLE_USER WITH ROLLBACK IMMEDIATE; DROP DATABASE practice_prices; END; CREATE DATABASE practice_prices");
    const pool = await open("practice_prices"), asked: URL[] = [];
    let answer: (url: URL) => Response = url => {
        const cursor = url.searchParams.get("cursor"), graded = url.searchParams.get("graded") === "only";
        return Response.json({ data: [card(cursor ? 2 : 1, graded ? slab("g" + cursor) : raw("r" + cursor, 50))], meta: { has_more: !cursor, cursor: { next: cursor ? null : "two" } } }, { headers: { "ratelimit-remaining": "9000" } });
    };
    const run = (pages?: number) => importPrices(pool, { pages, key: "practice", sleep: async () => {}, log: () => {}, get: (async (url: string) => { asked.push(new URL(url)); return answer(asked.at(-1)!); }) as typeof fetch });
    try {
        assert.match(await run(1), /pages asked for/);
        const good = answer;
        answer = () => new Response("", { status: 429 });
        assert.match(await run(), /answered 429/);
        answer = good;
        assert.equal(await run(), "everything is in");
        assert.deepEqual(asked.slice(0, 3).map(url => url.searchParams.get("cursor")), [null, "two", "two"]);
        const saved = await countPrices(pool);
        assert.deepEqual([saved.ungraded, saved.graded, Number(saved.pastPrices), saved.calls], [2, 2, 8, 9]);
        assert.equal(await run(), "everything is in");
        assert.equal(asked.length, 9);
        // A week later everything is read again, and a year that starts a day later adds nothing.
        await pool.request().query("UPDATE work.card_price_parts SET finished_at=DATEADD(day,-7,finished_at)");
        from = 1;
        assert.equal(await run(), "everything is in");
        assert.equal(asked.length, 17);
        assert.equal(Number((await countPrices(pool)).pastPrices), 8);
        from = 0;
        await pool.request().query("DELETE work.card_price_parts; UPDATE work.card_price_calls SET calls=700");
        assert.match(await run(), /today's 700/);
        assert.equal(asked.length, 17);
    } finally { await pool.close(); await master.close(); }
});
