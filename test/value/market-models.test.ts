import test from "node:test";
import assert from "node:assert/strict";
import { compareMarket, blendLogPrice } from "../../server/value/market-models.ts";
import { estimateValue } from "../../server/value/estimate.ts";
import { prepareSales } from "../../server/value/market-input.ts";

const at = "2026-12-21T19:00:00Z";
const sale = (id: number, price = 190, day = id) => ({
    id, itemId: String(id), price, soldOn: "2026-12-" + String(day).padStart(2, "0"),
    currency: "USD", sellerCountry: "US", saleType: "fixed_price", condition: "LP", conditionFrom: "title",
    attribution: "exact", variant: "Unlimited Holofoil", counted: true, graph: true, weight: 0, grader: null, grade: null
});
const sales = Array.from({length: 10}, (_,i) => sale(i+1));
const offer = (id: string, price = 230) => ({
    id, seller: id, price, shipping: 0, total: price, band: "LP", quotedAt: at, eligible: true
});
const subject = { id: "buyer-copy", seller: "owner" };
const prepare = (xs = sales) => prepareSales(xs, "LP", at);
const run = (asks = [offer("a")], history = sales) => compareMarket(prepare(history), asks, subject);

test("the $190 / $230 example blends in log space, with less influence from noisier asks", () => {
    const ask = 230 / 1.05;
    for (const [sigma, expected] of [[.20,195.48],[.10,204.01],[.05,212.90]]) {
        const x = blendLogPrice(190, ask, .1 ** 2, sigma ** 2);
        assert.equal(Math.round(x.price * 100), Math.round(expected * 100));
    }
    assert.ok(run().dynamic! > 190 && run().dynamic! < 230);
    assert.ok(run().kalman! > 190 && run().kalman! < 230);
    assert.ok(run([offer("a",145)]).dynamic! < 190);
    assert.ok(run([offer("a",145)]).kalman! < 190);
});

test("Value is the actual weighted median without mutations or future, duplicate and off-condition sales", () => {
    const xs = sales.map((s,i) => ({...s,price:100+5*i}));
    const before = structuredClone(xs);
    const base = estimateValue(structuredClone(xs), {kind:"raw", condition:"LP"}, at.slice(0,10));
    const prediction = run([], [...xs, xs[0],sale(20,999,21),sale(21,999,22),
        {...sale(22,500,18),condition:"NM"},{...sale(23,999,19),counted:false}]);
    assert.equal(prediction.current,base.price);
    assert.equal(prediction.dynamic,base.price);
    assert.equal(prediction.sales,10);
    assert.deepEqual(xs,before);
    assert.deepEqual(run([],xs),prediction);
    assert.equal(run([], [sale(1),sale(1,500)]).sales,0);
});

test("exclude self, seller, wrong condition, changed totals, unknown freight and expired or missing verification", () => {
    const bad = [{ id:subject.id },{seller:"OWNER"},{band:"MP"},{shipping:null},{total:500},
        {eligible:false},{eligible:undefined},{quotedAt:"2026-12-21T19:00:01Z"},
        {quotedAt:"2026-12-21T18:54:59Z"},{price:Infinity},{seller:""}];
    assert.deepEqual(run(bad.map((p,i)=>({...offer(String(i)),...p}))),run([]));
    assert.equal(run([offer("x",200),offer("x",230)]).sellers,0);
    const empty=run([offer("a")],[]);
    assert.equal(empty.dynamic,null);
    assert.equal(empty.kalman,null);
});

test("item price stays separate from delivered replacement cost and each seller contributes once", () => {
    const a={...offer("a"),shipping:8,total:238};
    const priced = run([a]);
    assert.ok(priced.listingWeight < run().listingWeight);
    // Freight affects reliability, never the item amount being blended.
    assert.equal(priced.dynamic, Math.round(190 * (230 / 1.05 / 190) ** priced.listingWeight * 100) / 100);
    assert.equal(run([a]).replacement,238);
    assert.deepEqual(run([a,{...offer("b",245),seller:"a"}]),run([a]));
    const offers=[a,offer("c",228),offer("d",232)];
    assert.ok(run(offers).listingWeight>run([a]).listingWeight);
    assert.ok(run(offers).listingWeight>run([a,offer("c",85),offer("d",600)]).listingWeight);
    assert.deepEqual(run(offers),run([...offers].reverse(),[...sales].reverse()));
});

test("Kalman trend can distinguish rising and falling histories with the same current median", () => {
    const up=sales.map((s,i)=>({...s,price:100+i*3}));
    const down=up.map((s,i)=>({...s,price:127-i*3}));
    assert.equal(run([],up).current,113.50);
    assert.equal(run([],up).current,run([],down).current);
    assert.ok(run([],up).kalman! > run([],down).kalman!);
    const old=sales.map(s=>({...s,soldOn:"2026-10-01"}));
    assert.ok(run([offer("a")],old).listingWeight>run().listingWeight);
});

test("a single inflated ask or token item with almost all its cost in shipping cannot swamp sparse sales", () => {
    const thin = [sale(1)];
    const inflated = run([offer("outlier",1900)],thin);
    const postage = run([{...offer("freight",1),shipping:229,total:230}],thin);
    for (const result of [inflated,postage]) {
        assert.ok(Math.abs(result.dynamic! - 190) < 19);
        assert.ok(Math.abs(result.kalman! - 190) < 19);
        assert.ok(result.listingWeight < run([offer("ordinary")],thin).listingWeight);
    }
    assert.equal(postage.replacement,230);
});
