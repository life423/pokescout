import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { loadSoldSales, parseConditionPrices, parseSale, parseVolume } from "../../server/value/market-data.ts";
import { checkSales, identityProblem, statedCondition } from "../../server/value/clean.ts";
import { estimateValue, outliers, weightedMedian } from "../../server/value/estimate.ts";
import type { CardPrinting, CheckedSale, SoldSale, ValueTarget } from "../../shared/market-value.ts";

// Recorded PKMNPrices responses for Base Set Charizard (December 2026). No live calls.
const fixture = (name: string) => JSON.parse(fs.readFileSync(new URL(`../fixtures/value/${name}`, import.meta.url), "utf8"));
const printing: CardPrinting = { catalogId: "pkmnprices-12927", cardId: 12927, name: "Charizard", number: "4/102", set: "Base Set", finish: "holo",
    edition: null, variant: "Holofoil", image: null };
const raw = (condition: "NM" | "LP" | "MP" | "HP" | "DMG"): ValueTarget => ({ kind: "raw", condition });
const psa8: ValueTarget = { kind: "graded", grader: "PSA", grade: "8", qualifier: null };
const TODAY = "2026-12-18";
let nextId = 1;
function sale(price: number, soldOn: string, extra: Partial<SoldSale> = {}): SoldSale {
    const id = nextId++;
    return { id, title: `Charizard 4/102 Base Set Holo ${id}`, price, currency: "USD", soldOn, saleType: "fixed_price", grader: null, grade: null, qualifier: null,
        variant: "Holofoil", attribution: "exact", sellerCountry: "US", url: null, itemId: String(100000000 + id), ...extra };
}

test("parses TCGplayer condition prices and sold sales from recorded responses", () => {
    const prices = parseConditionPrices(fixture("charizard-base-detail.json"), "Holofoil");
    assert.deepEqual(prices.map(row => [row.condition, row.price]), [["NM", 1000.69], ["LP", 520.93], ["MP", 371.21], ["HP", 270.86], ["DMG", 181.63]]);
    assert.deepEqual(parseConditionPrices(fixture("charizard-base-detail.json"), "Reverse Holofoil"), []);
    const sales = fixture("charizard-base-raw.json").data.map(parseSale);
    assert.equal(sales.length, 20);
    assert.deepEqual(sales[0], { id: 180576279, title: "Charizard 4/102 Base Set Holo", price: 325, currency: "USD", soldOn: "2026-12-17", saleType: "fixed_price",
        grader: null, grade: null, qualifier: null, variant: "Holofoil", attribution: "exact", sellerCountry: "US", url: "https://www.ebay.com/itm/800791604910", itemId: "800791604910" });
    const volume = parseVolume(fixture("charizard-base-volume.json"), "Holofoil", false);
    assert.ok(volume.length > 5 && volume.every(day => day.sales >= 0));
    assert.equal(volume.at(-1)!.date, "2026-12-17");
    assert.equal(volume.at(-1)!.sales, 11);
});

test("sold pages follow the cursor and stop at three pages", async () => {
    const paths: string[] = [];
    const page = fixture("charizard-base-psa8.json");
    const { sales, complete } = await loadSoldSales(12927, "Holofoil", psa8, async path => { paths.push(path); return { ...page, pagination: { has_more: true, next_cursor: `c${paths.length}`, count: 20 } }; });
    assert.equal(paths.length, 3);
    assert.match(paths[0]!, /^\/cards\/12927\/listings\/ebay\?graded=true&period=180d&sort=date_desc&limit=20&variant=Holofoil&grader=PSA&grade=8$/);
    assert.match(paths[1]!, /cursor=/);
    assert.equal(complete, false);
    assert.equal(sales.length, 60);
});

test("titles state conditions plainly, and hedges count as the lower one", () => {
    assert.equal(statedCondition("Charizard 4/102 Holo LP/NM"), "LP");
    assert.equal(statedCondition("Charizard Holo Unlimited MP"), "MP");
    assert.equal(statedCondition("Charizard Holo Rare 120 HP Stage 2"), null);
    assert.equal(statedCondition("Charizard Base Set DMG"), "DMG");
    assert.equal(statedCondition("Charizard Base Set Near Mint"), "NM");
    assert.equal(statedCondition("Charizard PSA 8 NM-MT"), null);
});

test("wrong printings, graded copies, lots and special printings never price a raw card", () => {
    const check = (title: string, extra: Partial<SoldSale> = {}) => identityProblem(sale(300, "2026-12-17", { title, ...extra }), printing, raw("NM"));
    assert.equal(check("Charizard 4/102 1st Edition Shadowless Holo"), "wrong-card");
    assert.equal(check("Charizard 11/102 Base Set Holo"), "wrong-card");
    assert.equal(check("ACE Graded Charizard 4/102 Base Set"), "graded-as-raw");
    assert.equal(check("Charizard 4/102 PSA 9 Mint"), "graded-as-raw");
    assert.equal(check("Charizard 4/102 Base Set Holo Lot of 3"), "lot");
    assert.equal(check("Charizard 4/102 Base Set Holo Japanese"), "other-language");
    assert.equal(check("Charizard 4/102 Proxy Holo"), "altered");
    assert.equal(check("Charizard 4/102 Base Set 4th Print UK"), "special-printing");
    assert.equal(check("Charizard 4/102 Base Set Holo", { attribution: "shared" }), null);
    assert.equal(check("Charizard Base Set Holo", { attribution: "shared" }), "wrong-card");
    assert.equal(check("Charizard Base Set Holo #4", { attribution: "unknown" }), "wrong-card");
    assert.equal(check("Charizard 4/102 Base Set Holo", { grader: "PSA", grade: "8" }), "other-grade");
    assert.equal(check("Charizard ex TAG TEAM Holo 4/102"), null);
    assert.equal(check("Charizard 4/102 Base Set Holo Unlimited LP"), null);
    const slab = (title: string, extra: Partial<SoldSale> = {}) => identityProblem(sale(1200, "2026-12-17", { title, grader: "PSA", grade: "8", ...extra }), printing, psa8);
    assert.equal(slab("Charizard 4/102 PSA 8 NM-MT"), null);
    assert.equal(slab("Charizard 4/102 PSA 9"), "other-grade");
    assert.equal(slab("Charizard 4/102 PSA 8", { grade: "9" }), "other-grade");
    assert.equal(identityProblem(sale(9000, "2026-12-17", { grader: "CGC", grade: "10", qualifier: "Pristine" }), printing,
        { kind: "graded", grader: "CGC", grade: "10", qualifier: null }), "other-grade");
});

test("a sale relisted soon after for much less is treated as unpaid; a confirmed rise is kept", () => {
    const unpaid = sale(900, "2026-12-01", { title: "1999 Charizard Holo Base Set 4/102 PSA 8 NM-MT Gem", saleType: "auction", grader: "PSA", grade: "8" });
    const relist = sale(600, "2026-12-09", { title: "1999 Charizard Holo Base Set 4/102 PSA 8 NM-MT Gem", saleType: "auction", grader: "PSA", grade: "8" });
    const others = [610, 590, 620, 605].map((price, i) => sale(price, `2026-12-1${i}`, { grader: "PSA", grade: "8", title: `Charizard PSA 8 copy ${i}` }));
    const checked = checkSales([unpaid, relist, ...others], printing, psa8);
    const first = checked.find(item => item.id === unpaid.id)!;
    assert.equal(first.reason, "unpaid-relist");
    assert.match(first.note!, /Sold again 8 days later for \$600\.00/);
    assert.equal(first.graph, true);
    assert.equal(checked.find(item => item.id === relist.id)!.counted, true);

    const spikeBase = [500, 510, 495].map((price, i) => sale(price, `2026-11-2${i}`, { grader: "PSA", grade: "8", title: `Charizard PSA 8 base ${i}` }));
    const lone = sale(800, "2026-12-10", { grader: "PSA", grade: "8", title: "Charizard PSA 8 lone" });
    assert.equal(checkSales([...spikeBase, lone], printing, psa8).find(item => item.id === lone.id)!.reason, "unconfirmed-spike");
    const confirmedA = sale(800, "2026-12-10", { grader: "PSA", grade: "8", title: "Charizard PSA 8 up a" });
    const confirmedB = sale(780, "2026-12-12", { grader: "PSA", grade: "8", title: "Charizard PSA 8 up b" });
    const risen = checkSales([...spikeBase, confirmedA, confirmedB], printing, psa8);
    assert.equal(risen.find(item => item.id === confirmedA.id)!.counted, true);
});

test("an auction far above Buy It Now prices is held out, and duplicates count once", () => {
    const fixed = [100, 105, 98, 102].map((price, i) => sale(price, `2026-12-1${i}`, { title: `Charizard 4/102 NM copy ${i}` }));
    const runaway = sale(190, "2026-12-09", { saleType: "auction", title: "Charizard 4/102 NM auction" });
    const twice = sale(101, "2026-12-16", { itemId: fixed[0]!.itemId, title: "Charizard 4/102 NM same item" });
    const checked = checkSales([...fixed, runaway, twice], printing, raw("NM"));
    assert.equal(checked.find(item => item.id === runaway.id)!.reason, "runaway-auction");
    // Newest first: the later copy of the same item counts, the earlier one is the duplicate.
    assert.equal(checked.find(item => item.id === fixed[0]!.id)!.reason, "duplicate");
    assert.equal(checked.find(item => item.id === fixed[0]!.id)!.graph, false);
    assert.equal(checked.find(item => item.id === twice.id)!.counted, true);
});

test("outliers use 4.45 MAD or half the median, whichever is wider", () => {
    const items = [100, 102, 98, 101, 99, 300, 30].map(price => ({ ...sale(price, "2026-12-10"), counted: true, reason: null, note: null, graph: true, statedCondition: null, weight: 0 })) as CheckedSale[];
    const held = outliers(items);
    assert.deepEqual([...held.entries()].map(([item, reason]) => [item.price, reason]).sort(), [[30, "outlier-low"], [300, "outlier-high"]]);
    assert.equal(weightedMedian([{ price: 10, weight: 1 }, { price: 20, weight: 1 }]), 15);
    assert.equal(weightedMedian([{ price: 10, weight: 1 }, { price: 20, weight: 3 }]), 20);
});

test("Base Set Charizard: PSA 8 from 30 days of sales, raw values by condition", () => {
    const tcg = parseConditionPrices(fixture("charizard-base-detail.json"), "Holofoil");
    const slabs = checkSales(fixture("charizard-base-psa8.json").data.map(parseSale), printing, psa8);
    const graded = estimateValue(slabs, psa8, tcg, TODAY);
    assert.equal(graded.method, "ebay");
    assert.equal(graded.windowDays, 30);
    assert.equal(graded.confidence, "high");
    assert.ok(graded.price! > 1100 && graded.price! < 1350, String(graded.price));
    // The two UK fourth-print copies at $5,000 never count.
    assert.ok(slabs.filter(item => item.price >= 4999).every(item => item.reason === "special-printing"));
    const weights = slabs.filter(item => item.counted).reduce((sum, item) => sum + item.weight, 0);
    assert.ok(Math.abs(weights - 1) < 0.01);

    const moderately = estimateValue(checkSales(fixture("charizard-base-raw.json").data.map(parseSale), printing, raw("MP")), raw("MP"), tcg, TODAY);
    assert.equal(moderately.method, "ebay");
    assert.equal(moderately.salesUsed, 3);

    const nearMint = checkSales(fixture("charizard-base-raw.json").data.map(parseSale), printing, raw("NM"));
    const nm = estimateValue(nearMint, raw("NM"), tcg, TODAY);
    assert.equal(nm.method, "ebay-calibrated");
    assert.ok(nm.price! > 700 && nm.price! < 1000, String(nm.price));
    assert.ok(nearMint.filter(item => item.counted).every(item => item.reason === null && item.weight > 0));
    assert.ok(nearMint.some(item => item.reason === "condition-unstated"));
});

test("too few sales falls back to TCGplayer, and nothing at all gives no number", () => {
    const tcg = [{ condition: "NM" as const, price: 50, asOf: "" }];
    const one = checkSales([sale(48, "2026-12-10", { title: "Charizard 4/102 NM" })], printing, raw("NM"));
    assert.deepEqual(estimateValue(one, raw("NM"), tcg, TODAY).method, "tcgplayer");
    const nothing = estimateValue([], psa8, [], TODAY);
    assert.equal(nothing.price, null);
    assert.equal(nothing.confidence, "none");
});

test("Shadowless Unlimited: an unattributed sale counts only when its title says Shadowless", () => {
    const shadowless: CardPrinting = { ...printing, catalogId: "pkmnprices-19079", cardId: 19079, name: "Blastoise", number: "2/102", set: "Base Set (Shadowless)", edition: "shadowless", variant: "Unlimited Holofoil" };
    const unattributed = (title: string) => sale(500, "2026-12-10", { title, variant: "Unlimited Holofoil", attribution: "unknown" });
    assert.equal(identityProblem(unattributed("Shadowless Blastoise 2/102 Holo NM"), shadowless, raw("NM")), null);
    assert.equal(identityProblem(unattributed("Blastoise 2/102 Holo Base Set"), shadowless, raw("NM")), "wrong-card");
    assert.equal(identityProblem(unattributed("1st Edition Shadowless Blastoise 2/102"), shadowless, raw("NM")), "wrong-card");
});

test("rules without AI: autographs, sketches and sealed packs aren't the card", () => {
    const psa10: ValueTarget = { kind: "graded", grader: "PSA", grade: "10", qualifier: null };
    const slab = (title: string) => sale(5000, "2026-12-01", { title, grader: "PSA", grade: "10" });
    assert.equal(identityProblem(slab("1999 Charizard 4/102 BASE PSA 10 Auto MITSUHIRO ARITA Big Head Sketch"), printing, psa10), "altered");
    assert.equal(identityProblem(slab("1999 POKEMON BASE SET LONG PACK CHARIZARD PSA 10"), printing, psa10), "lot");
    assert.equal(identityProblem(slab("Charizard Base Set Booster Pack Art PSA 10"), printing, psa10), "lot");
    // "Pack fresh" describes a card straight from a pack: still the card.
    assert.equal(identityProblem(sale(400, "2026-12-01", { title: "Charizard 4/102 Base Set Holo pack fresh NM" }), printing, raw("NM")), null);
});

test("a card whose price climbed isn't a runaway auction: auctions compare with nearby sales only", () => {
    const psa10: ValueTarget = { kind: "graded", grader: "PSA", grade: "10", qualifier: null };
    const slab = (price: number, soldOn: string, saleType: SoldSale["saleType"]) => sale(price, soldOn, { title: `Charizard 4/102 Base Set PSA 10 ${nextId}`, grader: "PSA", grade: "10", saleType });
    const sales = [slab(34800, "2026-11-27", "fixed_price"), slab(32600, "2026-11-23", "auction"), slab(38600, "2026-11-04", "auction"),
        slab(8000, "2026-08-16", "fixed_price"), slab(10300, "2026-08-14", "fixed_price"), slab(10000, "2026-07-23", "fixed_price")];
    const checked = checkSales(sales, printing, psa10);
    assert.ok(checked.filter(item => item.price > 30000).every(item => item.counted), "the November sales count");
    const estimate = estimateValue(checked, psa10, [], TODAY);
    assert.ok(estimate.price! > 30000, `value follows the recent sales, got ${estimate.price}`);
    // An auction far above Buy It Now sales in the same weeks is still held out (as a spike or a runaway).
    const spike = checkSales([slab(30000, "2026-12-10", "auction"), slab(10000, "2026-12-08", "fixed_price"), slab(10200, "2026-12-05", "fixed_price"), slab(9900, "2026-12-01", "fixed_price")], printing, psa10);
    assert.equal(spike[0]!.counted, false);
    assert.ok(["runaway-auction", "unconfirmed-spike"].includes(spike[0]!.reason!));
});
