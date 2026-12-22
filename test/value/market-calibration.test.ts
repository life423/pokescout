import test from "node:test";
import assert from "node:assert/strict";
import { freezeForecast, scoreForecasts, studyForAudit, trackMarket } from "../../server/value/market-calibration.ts";

const time = "2026-12-21T12:00:00Z";
const printing = { name: "Example", set: "Example set", number: "1/10", edition: "unlimited", finish: "holo",
    catalogId: "pkmnprices-1", variant: "Holofoil" };
const h = { condition: "LP", current: 190, asOf: time,
    samples: [5, 3, 1].map(age => ({ age, weight: 1/3, reliability: 1, price: 190 })) };
const subject = { id: "private-item", seller: "origin" };
const offer = (id: string, price: number) => ({ id, seller: id, price, shipping: 0, total: price,
    eligible: true, band: "LP", quotedAt: time });
const frozen = () => freezeForecast(printing, h, [offer("private-seller", 230), offer("second", 245)], subject)!;
const next = (date: string, price: number, id = String(price)) => ({
    printing, day: date, price, condition: "LP", id
});

test("forecasts are private, aggregated, and absent without both sources", () => {
    const f = frozen();
    assert.equal(f.sellers, 2);
    assert.ok(f.dynamic > 190 && f.dynamic < 230);
    assert.ok(f.floorDynamic < f.dynamic);
    assert.ok(f.noDiscount > f.dynamic);
    assert.doesNotMatch(JSON.stringify(f), /private|origin|replacement|:230\b|:245\b/);
    assert.equal(freezeForecast(printing,h,[offer("ORIGIN",5)],subject), undefined);
    assert.equal(freezeForecast(printing,{...h, current:null},[offer("new",5)],subject), undefined);
    const e = {};
    trackMarket(e, () => f);
    assert.deepEqual(e, {});
    assert.deepEqual(studyForAudit(e), f);
    trackMarket(e, () => { throw new Error("bad evidence"); });
    assert.equal(studyForAudit(e), undefined);
});

test("score only later closed UTC days, one outcome per printing and condition, first day median", () => {
    const f = frozen();
    const day = "2026-12-23";
    const rows = [next("2026-12-21", 1), next("2026-12-22", 1),
        {...next("2026-12-22", 2), condition:"NM"},
        next(day, 190), next(day, 190), next(day, 230), next("2026-12-24", 999)];
    rows[1].printing = {...printing, edition: "first-edition"};
    const scores = scoreForecasts([f, {...f, asOf:"2026-12-22T12:00:00Z"}], rows, "2026-12-25");
    assert.equal(scores.matched,1);
    assert.equal(scores.repeated,1);
    assert.equal(scores.metrics.current.medianUsd,20);
    assert.equal(scores.metrics.current.medianPct,100*20/210);
    assert.equal(scores.metrics.dynamic.better,1);
    assert.equal(scores.relationship.mid,null);
    assert.deepEqual(scoreForecasts([f], rows, day).pending,1);
    assert.deepEqual(scoreForecasts([f], [next("2027-01-21",200)], "2027-01-22").expired,1);
    assert.equal(scoreForecasts([f], [], "2026-12-31").metrics.dynamic.medianPct,null);
    assert.deepEqual(scoreForecasts([f], rows, "2026-12-25"), scoreForecasts([f], rows.reverse(), "2026-12-25"));
});

test("conflicting IDs never become two votes and unmatched variants cannot settle a forecast", () => {
    const a = next("2026-12-22", 123);
    const later = "2026-12-23";
    for (const field of ["variant", "catalogId", "finish", "set", "number"]) {
        assert.equal(scoreForecasts([frozen()], [{...a,printing:{...printing,[field]:"other"}}], later).matched, 0);
    }
    assert.equal(scoreForecasts([frozen()], [a,{...a,price:500}], later).matched, 0);
});

import { finalistForecast, rememberPaidPage, verifiedSales } from "../../server/value/market-evidence.ts";

const comparison = () => {
    const market = { identity: printing, source: "PKMNPrices", grader: "raw", attribution: "exact",
        sales: [{id:1,title:"Example 1/10 LP", price:190,currency:"USD",sold_at:"2026-12-19",
            sale_type:"fixed_price",variant:"Holofoil",attribution:"exact",listing_url:"https://www.ebay.com/itm/111111111111"}] };
    const group = [market];
    rememberPaidPage(group,printing,{data:market.sales});
    return group;
};
const candidate = (id:string, price:number) => ({
    ...offer(id,price), identity:printing, psa:6, destination:"same", surface:0, corners:1, edges:1
});
test("only verified peers of the exact raw printing and destination can move a Find forecast", () => {
    const market = comparison(), first = candidate("a", 175), peer = candidate("b", 230);
    const run = (p=peer) => finalistForecast(time,market, first,[first,p]);
    const f = run()!;
    assert.equal(f.current,190);
    assert.equal(f.sellers,1);
    assert.ok(f.dynamic > 190);
    for (const bad of [{seller:"A"}, {id:"a"}, {limitedViews:true}, {destination:"different"},
        {shipping:null},{eligible:false},{band:"NM"},{surface:null},{quotedAt:"2026-12-21T11:52:00Z"},
        {identity:{...printing,finish:"reverse-holo"}}, {identity:{...printing,edition:"first-edition"}}])
        assert.equal(run({...peer,...bad}),undefined);
    assert.equal(finalistForecast(time,market,{...first,psa:9,band:"NM"},[peer]),undefined);
    market[0].sales[0].sold_at = time;
    assert.equal(run(), undefined);
    market[0].sales[0].sold_at = "2026-12-18";
    market[0].sales[0].title = "Example 1/10 MP";
    assert.equal(run(), undefined);
    market[0].sales[0].title = "Example 1/10 LP";
    market[0].sales[0].listing_url = "https://www.ebay.com/itm/123456789123";
    assert.equal(run({...peer,id:"v1|123456789123|0"}),undefined);
});

test("future outcome checks reject slabs, unknown condition, other editions, and unconfirmed sales", () => {
    const sale = {id:1,itemId:"123",soldOn:"2026-12-23",title:"Example 1/10 LP",price:100,
        currency:"USD", variant:"Holofoil",attribution:"exact",saleType:"auction",grade:null,grader:null,qualifier:null};
    assert.equal(verifiedSales(printing,[sale]).length,1);
    for(const bad of [{title:"Example 1/10"}, {title:"Example 1/10 1st Edition LP"},{grade:"7"},{title:"Example 1/10 LP PSA 6"},
        {currency:"EUR"},{price:0},{saleType:null},{variant:"Normal"},{attribution:"shared"}])
        assert.equal(verifiedSales(printing,[{...sale,...bad}]).length,0);
});

test("the descriptive relationship separates an intercept from the share of the gap", () => {
    const fs = Array.from({length:25}, (_,i) => ({...frozen(),mid:i-12,floor:0,
        printing:{...printing,catalogId:"pkmnprices-"+(i+1)}}));
    const later = fs.map((f,i) => ({...next("2026-12-23",f.current*Math.exp(.04 + .6*f.mid/20),String(i)), printing:f.printing}));
    const result = scoreForecasts(fs,later,"2026-12-24");
    assert.equal(result.matched,25);
    assert.ok(Math.abs(result.relationship.mid!.slope-.6)<1e-10);
    assert.ok(Math.abs(result.relationship.mid!.intercept-.04)<1e-10);
    assert.equal(result.relationship.floor,null);
    assert.equal(scoreForecasts(fs.slice(0,19),later,"2026-12-24").relationship.mid,null);
});

test("duplicate provider rows cannot select an arbitrary sale price", () => {
    const market = comparison(), sale = market[0].sales[0];
    for (const conflict of [{price:900},{title:"Example 1/10 MP"},{sold_at:"2026-12-20"}]) {
        const other = {...sale,id:2,...conflict};
        for(const rows of [[sale,other],[other,sale]]){
            const group = [];
            rememberPaidPage(group,printing,{data:rows});
            assert.equal(finalistForecast(time,group,candidate("a",175),[candidate("b",230)]),undefined);
        }
    }
    const group = [];
    rememberPaidPage(group,printing,{data:[sale,{...sale,id:2}]});
    assert.equal(finalistForecast(time,group,candidate("a",175),[candidate("b",230)])?.sales,1);
});

test("90-day boundary uses closed UTC dates even late in the day", () => {
    const market = comparison(), sale = market[0].sales[0];
    const day = (age:number) => new Date(Date.parse(time)-age*86400000).toISOString().slice(0,10);
    for(const age of [90,91,0]){
        sale.sold_at=day(age);
        assert.equal(finalistForecast(time,market,candidate("a",175),[candidate("b",230)])?.current,age===90?190:undefined);
    }
});

test("zero-padded collector numbers cannot count the same future result twice", () => {
    const f = frozen();
    const padded = {...f, printing:{...printing,number:"001/010"}};
    const day = "2026-12-23";
    const rows = [next(day,210), {...next(day,210),printing:padded.printing}];
    const scores = scoreForecasts([f,padded],rows,"2026-12-25");
    assert.equal(scores.matched,1);
    assert.equal(scores.repeated,1);
});

test("separate front-and-back study requires two supported views and leaves strict estimates untouched", () => {
    const group = comparison();
    const first=candidate("a",170), strict=candidate("b",200);
    const two = {...candidate("c",210),limitedViews:true,twoViews:true};
    const calculate=(subject,peers)=>finalistForecast(time,group,subject,peers);
    assert.equal(calculate(first,[two])?.coverage,"two-view");
    assert.equal(calculate(two,[strict])?.coverage,"two-view");
    assert.equal(calculate(first,[strict,two])?.coverage,"strict");
    assert.equal(calculate(first,[strict,two])?.sellers,1);
    assert.equal(calculate(first,[{...two,twoViews:false}]),undefined);
    assert.equal(calculate(first,[{...two,edges:null}]),undefined);
    assert.equal(calculate(first,[{...two,seller:"a"}]),undefined);
});

test("private Find study identifies the failed evidence gate after strict and two-view attempts", async () => {
    const { marketAuditFields } = await import("../../server/value/market-calibration.ts");
    const first = candidate("subject",175), peer = candidate("other-seller",230);
    function audit(group = comparison(), winner = first, other = peer) {
        const result = {};
        trackMarket(result, miss => finalistForecast(time,group,winner,[winner,other],miss));
        const forecast = studyForAudit(result);
        const fields = marketAuditFields(result);
        assert.equal(fields.marketStudy, forecast);
        assert.deepEqual(result, {});
        return fields;
    }
    assert.deepEqual(audit([],first), {marketStudyMiss:"no-exact-paid-page"});
    assert.deepEqual(audit(comparison(),{...first,sellerWarning:true}), {marketStudyMiss:"no-reliable-subject"});
    const ambiguous = comparison();
    rememberPaidPage(ambiguous,printing,{data:ambiguous[0].sales});
    assert.deepEqual(audit(ambiguous), {marketStudyMiss:"ambiguous-paid-page"});
    const mismatched = comparison();
    mismatched[0].sales[0].title = "Example 1/10 MP";
    assert.deepEqual(audit(mismatched), {marketStudyMiss:"no-matching-condition-sales"});
    for (const bad of [{seller:"SUBJECT"}, {band:"NM"}, {shipping:null}, {limitedViews:true}])
        assert.deepEqual(audit(comparison(),first,{...peer,...bad}), {marketStudyMiss:"no-verified-competing-seller"});
    const rescued = audit(comparison(),first,{...peer,limitedViews:true,twoViews:true});
    assert.equal(rescued.marketStudy?.coverage, "two-view");
    assert.equal(rescued.marketStudyMiss, undefined);
});
