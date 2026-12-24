import { test } from "node:test";
import assert from "node:assert/strict";
import { compareToMarket, gapText, isEbayLink } from "../../shared/shop/compare.ts";
import { referenceFrom } from "../../shared/shop/pokescout.ts";
import { NOW, compare, copy, market, minutesAgo, photo, raw, ref, scenarios, slab, storeCopies } from "./fixtures.ts";

const NM = raw("NM"), LP = raw("LP");

test("instant: the Pokescout price alone, before any eBay check", () => {
    const c = scenarios.instant();
    assert.equal(c.reference?.cents, 20000);
    assert.equal(c.status, "not-checked");
    assert.equal(c.buyNow, null);
    assert.equal(c.gap, null);
});

test("after the check: the Pokescout price beside the cheapest checked NM copy, $180 delivered", () => {
    const c = scenarios.store();
    assert.equal(c.buyNow?.itemId, "nm1");
    assert.equal(c.buyNow?.deliveredCents, 18000);
    assert.deepEqual(c.gap, { cents: 2000, text: "$20 under the Pokescout price" });
    assert.equal(c.copies.length, 5);
    assert.equal(c.typical?.cents, 18640);
    assert.equal(c.status, "final");
    assert.deepEqual(c.excluded, []);
});

test("copies come back cheapest delivered first whatever order the market sent", () => {
    const c = compare(photo(NM), ref(NM, 20000), market(NM, [...storeCopies].reverse()));
    assert.deepEqual(c.copies.map(k => k.itemId), ["nm1", "nm2", "nm3", "nm4", "nm5"]);
});

test("a copy in another band never counts, and a slab never counts for a raw card", () => {
    const c = compare(photo(NM), ref(NM, 20000), market(NM, [copy("lp", LP, 9000, 0), copy("psa", slab("PSA", "9"), 15000, 0), ...storeCopies]));
    assert.equal(c.buyNow?.itemId, "nm1");
    assert.deepEqual(c.excluded.map(e => [e.itemId, e.reason]), [["lp", "other-band"], ["psa", "other-band"]]);
    assert.equal(c.typical, null, "a typical price that included a dropped copy is not shown");
});

test("price parts that don't add up are left out, so unknown shipping can never pass as free", () => {
    const missing = { ...copy("x", NM, 15000, 0), shippingCents: NaN };
    const wrong = { ...copy("y", NM, 15000, 900), deliveredCents: 15000 };
    const c = compare(photo(NM), ref(NM, 20000), market(NM, [missing, wrong, ...storeCopies]));
    assert.equal(c.buyNow?.itemId, "nm1");
    assert.deepEqual(c.excluded.map(e => e.reason), ["price-mismatch", "price-mismatch"]);
});

test("import: null means a domestic copy; an international copy with no valid import quote is disqualified", () => {
    const intl = copy("intl", NM, 16000, 1200, { importCents: 900 });
    const c = compare(photo(NM), ref(NM, 20000), market(NM, [intl, ...storeCopies]));
    assert.equal(c.buyNow?.itemId, "nm1", "$160 + $12 shipping + $9 import = $181, over $180");
    assert.equal(c.copies[1]!.itemId, "intl");
    const unquoted = { ...copy("u", NM, 15000, 0), importCents: undefined as unknown as null };
    const negative = { ...copy("n", NM, 15000, 0), importCents: -100, deliveredCents: 14900 };
    const dropped = compare(photo(NM), ref(NM, 20000), market(NM, [unquoted, negative]));
    assert.deepEqual(dropped.excluded.map(e => e.reason), ["price-mismatch", "price-mismatch"]);
});

test("a $0 item or total never passes", () => {
    const free = copy("free", NM, 0, 0);
    const c = compare(photo(NM), ref(NM, 20000), market(NM, [free]));
    assert.deepEqual(c.excluded, [{ itemId: "free", reason: "price-mismatch" }]);
});

test("only an https link to eBay can be shown", () => {
    assert.equal(isEbayLink("https://www.ebay.com/itm/123456789012"), true);
    assert.equal(isEbayLink("https://ebay.com/itm/123456789012"), true);
    for (const bad of ["http://www.ebay.com/itm/1", "https://ebay.com.evil.example/itm/1", "javascript:alert(1)", "https://user@www.ebay.com/itm/1", "https://www.ebay.com:8443/itm/1", "not a url"]) assert.equal(isEbayLink(bad), false, bad);
    const c = compare(photo(NM), ref(NM, 20000), market(NM, [copy("h", NM, 15000, 0, { url: "http://www.ebay.com/itm/123456789012" }), ...storeCopies]));
    assert.deepEqual(c.excluded, [{ itemId: "h", reason: "bad-link" }]);
});

test("a final answer drops quotes older than five minutes or from the future; a paused one keeps its earlier check", () => {
    const stale = copy("old", NM, 15000, 0, { quotedAt: minutesAgo(6) });
    const future = copy("future", NM, 15500, 0, { quotedAt: minutesAgo(-3) });
    const fresh = copy("fresh", NM, 16000, 0, { quotedAt: minutesAgo(5) });
    const c = compare(photo(NM), ref(NM, 20000), market(NM, [stale, future, fresh]));
    assert.equal(c.buyNow?.itemId, "fresh");
    assert.deepEqual(c.excluded.map(e => [e.itemId, e.reason]), [["old", "quote-stale"], ["future", "quote-stale"]]);
    const partial = compare(photo(NM), ref(NM, 20000), market(NM, [stale, fresh], { status: "partial" }));
    assert.equal(partial.buyNow?.itemId, "fresh");
    assert.equal(partial.status, "partial", "a partial answer stays marked partial");
    const paused = scenarios.paused();
    assert.equal(paused.buyNow?.itemId, "nm1");
    assert.equal(paused.cachedAt, minutesAgo(200));
});

test("no crown while checking, and only a re-checked copy may show as the lowest so far", () => {
    const c = scenarios.checking();
    assert.equal(c.buyNow, null);
    assert.equal(c.lowestSoFarCents, 18640);
    assert.equal(c.typical, null);
    assert.equal(c.gap, null);
    // The service says $120 so far, but that copy is for another band: its price must not show.
    const wrong = compare(photo(NM), ref(NM, 20000), market(NM, [copy("lp", LP, 12000, 0), copy("c1", NM, 18000, 0)], { status: "checking", lowestSoFarCents: 12000, buyNow: null }));
    assert.equal(wrong.lowestSoFarCents, 18000);
    const none = compare(photo(NM), ref(NM, 20000), market(NM, [], { status: "checking", lowestSoFarCents: 12000, buyNow: null }));
    assert.equal(none.lowestSoFarCents, null);
});

test("a copy under 40% of the Pokescout price counts only from an established seller", () => {
    const cheap = copy("cheap", NM, 7000, 500, { seller: { name: "new", feedbackPct: 100, feedbackScore: 12 } });
    const trusted = copy("trusted", NM, 7500, 0, { seller: { name: "old", feedbackPct: 98, feedbackScore: 50 } });
    const c = compare(photo(NM), ref(NM, 20000), market(NM, [cheap, trusted]));
    assert.equal(c.buyNow?.itemId, "trusted");
    assert.deepEqual(c.excluded, [{ itemId: "cheap", reason: "too-good-to-be-true" }]);
    const atLine = copy("line", NM, 8000, 0, { seller: { name: "new", feedbackPct: 100, feedbackScore: 1 } });
    assert.equal(compare(photo(NM), ref(NM, 20000), market(NM, [atLine])).buyNow?.itemId, "line", "exactly 40% is not under 40%");
    assert.equal(compare(photo(NM), null, market(NM, [cheap])).buyNow?.itemId, "cheap", "without a Pokescout price the gate can't apply");
});

test("a Pokescout price for another band is ignored, so an old NM price can't drop real LP copies", () => {
    // The buyer switched NM → LP; the NM price ($400) is still in hand. LP copies at $140 are under 40% of it.
    const lpCopy = copy("lp", LP, 14000, 0, { seller: { name: "new", feedbackPct: 100, feedbackScore: 3 } });
    const c = compare(photo(LP), ref(NM, 40000), market(LP, [lpCopy]));
    assert.equal(c.reference, null);
    assert.equal(c.buyNow?.itemId, "lp");
    assert.deepEqual(c.excluded, []);
});

test("the same listing twice counts once", () => {
    const c = compare(photo(NM), ref(NM, 20000), market(NM, [storeCopies[0]!, storeCopies[0]!, storeCopies[1]!]));
    assert.equal(c.copies.length, 2);
    assert.deepEqual(c.excluded, [{ itemId: "nm1", reason: "duplicate" }]);
});

test("a market for another band says nothing about this one", () => {
    const c = compare(photo(LP, ["NM", "LP"]), ref(LP, 15000), market(NM, storeCopies));
    assert.equal(c.status, "not-checked");
    assert.equal(c.buyNow, null);
    assert.equal(c.copies.length, 0);
});

test("no checked copy: other bands are named instead", () => {
    const c = scenarios.nocopy();
    assert.equal(c.buyNow, null);
    assert.equal(c.status, "none");
    assert.equal(c.otherBands, "Copies in other conditions: LP from $138.");
});

test("the gap is said in dollars against the Pokescout price", () => {
    assert.equal(gapText(20000, 18000), "$20 under the Pokescout price");
    assert.equal(gapText(6400, 7100), "$7 over the Pokescout price");
    assert.equal(gapText(5000, 5000), "Same as the Pokescout price");
    assert.throws(() => compareToMarket({ card: photo(NM), reference: null, market: null, now: "not a time" }), RangeError);
});

test("the starting price comes from Check value's Pokescout price, never for Any or a qualified slab", () => {
    const price = { price: 384.05, basis: "buy-it-now" as const, salesUsed: 150, lastSale: "2026-12-20", estimated: false, auction: null, market: null };
    assert.deepEqual(referenceFrom({ kind: "raw", condition: "LP" }, price), { band: LP, cents: 38405, estimated: false, salesUsed: 150 });
    assert.deepEqual(referenceFrom({ kind: "graded", grader: "PSA", grade: "9", qualifier: null }, price)?.band, slab("PSA", "9"));
    assert.equal(referenceFrom({ kind: "raw", condition: "any" }, price), null);
    assert.equal(referenceFrom({ kind: "graded", grader: "BGS", grade: "10", qualifier: "Black Label" }, price), null);
    assert.equal(referenceFrom({ kind: "raw", condition: "LP" }, { ...price, price: 0 }), null);
    assert.equal(referenceFrom({ kind: "raw", condition: "LP" }, { ...price, price: NaN }), null);
    assert.equal(referenceFrom({ kind: "raw", condition: "LP" }, null), null);
});

test("Any condition: no Pokescout price and no like-for-like copies", () => {
    const c = compareToMarket({ card: photo(raw("any")), reference: null, market: null, now: NOW });
    assert.equal(c.reference, null);
});
