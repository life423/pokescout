import assert from "node:assert/strict";
import test from "node:test";
import { createSalesStore, REFRESH_HOURS } from "../../server/value/sales-store.ts";

const query = { cardId: 99001, variant: null, target: { kind: "raw", condition: "NM" } } as const;
const page = (id: number, pagination: unknown) => ({ data: [{
    id, title: "Example NM", price: 10, currency: "USD", sold_at: "2026-12-01",
    ingested_at: `2026-12-01T00:00:0${id}Z`, listing_url: `https://www.ebay.com/itm/${100000000000 + id}`,
}], pagination });
const end = { has_more: false };
const more = (next_cursor: string) => ({ has_more: true, next_cursor });

function fixture() {
    let now = Date.parse("2026-12-02T00:00:00Z");
    type Saved = Parameters<NonNullable<NonNullable<Parameters<typeof createSalesStore>[0]>["store"]>["write"]>[1];
    let saved: Saved | null = null;
    const replies: unknown[] = [], calls: URLSearchParams[] = [];
    const store = createSalesStore({
        get: async path => {
            calls.push(new URL(path, "https://fixture.invalid").searchParams);
            assert.ok(replies.length, "unexpected extra page");
            return replies.shift();
        },
        now: () => now, keep: async () => false, cachedPage: async () => null,
        store: { read: async () => saved, write: async (_, value) => { saved = value; } },
    });
    return { store, replies, calls, saved: () => saved, expire: () => { now += (REFRESH_HOURS + 1) * 3600000; } };
}

const legacyEnd = (id: number) => ({ data: page(id, end).data, next_cursor: null });

test("a legacy top-level null cursor retains the terminal rows on fill and refresh", async () => {
    const f = fixture();
    f.replies.push(legacyEnd(1), legacyEnd(2));
    const initial = await f.store.load(query);
    assert.deepEqual(initial.sales.map(s => s.id), [1]);
    assert.equal(initial.complete, true);
    f.expire();
    const refreshed = await f.store.load(query);
    assert.equal(refreshed.complete, true);
    assert.deepEqual(refreshed.sales.map(s => s.id), [2, 1]);
    assert.equal(f.calls.length, 2);
    assert.equal(f.calls[1]?.get("since"), "2026-12-01T00:00:01Z");
});

test("a legacy end cannot override a continuation or malformed pagination", async () => {
    for (const fields of [{ has_more: true }, { pagination: {} }, { pagination: null },
        { pagination: { has_more: true, next_cursor: null } }, { next_cursor: "" }, { next_cursor: "A" }]) {
        const f = fixture();
        f.replies.push({ ...legacyEnd(1), ...fields });
        assert.equal((await f.store.load(query)).complete, false);
        assert.equal(await f.store.current(query), false);
        assert.equal(f.calls.length, 1);
    }
    const f = fixture();
    f.replies.push({ ...legacyEnd(1), pagination: more("A") }, page(2, more("A")), legacyEnd(2));
    assert.equal((await f.store.load(query)).complete, false);
    assert.equal(f.saved()?.backfill?.cursor, "A");
    const resumed = await f.store.load(query);
    assert.equal(resumed.complete, true);
    assert.deepEqual(resumed.sales.map(s => s.id), [2, 1]);
    assert.deepEqual(f.calls.map(p => p.get("cursor")), [null, "A", "A"]);
});

test("only an explicit end can complete a first page, and an invalid boundary cannot lock out recovery", async () => {
    for (const pagination of [undefined, {}, { has_more: true }, more("   "), { has_more: true, next_cursor: 3 }]) {
        const f = fixture();
        f.replies.push(page(1, pagination), page(1, end));
        assert.equal((await f.store.load(query)).complete, false);
        assert.equal(await f.store.current(query), false);
        assert.equal(f.calls.length, 1);
        assert.equal((await f.store.load(query)).complete, true);
        assert.equal(f.calls.length, 2);
    }
});

test("an invalid refresh leaves the last safe checkpoint available for the next lookup", async () => {
    const f = fixture();
    f.replies.push(page(1, end), page(2, { has_more: true }), page(2, end));
    await f.store.load(query);
    const before = f.saved()!;
    f.expire();
    const incomplete = await f.store.load(query);
    assert.equal(incomplete.complete, false);
    assert.ok(incomplete.sales.some(s => s.id === 1));
    assert.equal(f.saved()?.checkpoint, before.checkpoint);
    assert.equal(f.saved()?.refreshedAt, before.refreshedAt);
    assert.equal(await f.store.current(query), false);
    const recovered = await f.store.load(query);
    assert.equal(f.calls[2]?.get("since"), before.checkpoint);
    assert.equal(recovered.complete, true);
    assert.deepEqual(recovered.sales.map(s => s.id), [2, 1]);
});

test("a saved top-up gap cannot close by repeating its starting cursor", async () => {
    const f = fixture();
    f.replies.push(page(1, end), page(4, more("A")), page(3, more("B")), page(2, more("C")));
    await f.store.load(query);
    f.expire();
    assert.equal((await f.store.load(query)).complete, false);
    const boundary = f.saved()?.gaps;
    assert.equal(boundary?.[0]?.cursor, "C");
    f.expire();
    f.replies.push({ data: [], pagination: end }, page(5, more("C")));
    assert.equal((await f.store.load(query)).complete, false);
    assert.equal(f.calls.length, 6);
    assert.deepEqual(f.saved()?.gaps, boundary);
    f.expire();
    f.replies.push({ data: [], pagination: end }, page(5, end));
    assert.equal((await f.store.load(query)).complete, true);
    assert.equal(f.calls[7]?.get("cursor"), "C");
});

test("a repeated cursor does not finish the sample or retry in the same load", async () => {
    const f = fixture();
    f.replies.push(page(1, more("A")), page(2, more("B")), page(3, more("A")), page(3, end));
    assert.equal((await f.store.load(query)).complete, false);
    assert.equal(f.calls.length, 3);
    assert.equal(f.saved()?.backfill?.cursor, "B");
    assert.equal(await f.store.current(query), false);
    const result = await f.store.load(query);
    assert.equal(f.calls[3]?.get("cursor"), "B");
    assert.equal(result.complete, true);
    assert.deepEqual(result.sales.map(s => s.id), [3, 2, 1]);
});
