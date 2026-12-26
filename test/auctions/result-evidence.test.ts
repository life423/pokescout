import "../fixtures/isolated-data.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { auctionCard, findAuctions, sightingOf, type AuctionDependencies } from "../../server/auctions/run.ts";
import type { AuctionEvent } from "../../shared/auctions/types.ts";
import { displayBid, quoteStatus, supportedForecast } from "../../client/src/components/auctions/format.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { boundValue } from "../../server/auctions/printing.ts";
import { nextBid } from "../../shared/auctions/predict.ts";
import { auctionBidTerms, rememberSearchSummaries, searchSummaryDetails, type ListingDetails } from "../../server/ebay/listings.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { CardValue } from "../../shared/market-value.ts";
import { auctionView } from "../../client/src/components/auctions/view.ts";
import { reduceAuctionEvent, type AuctionRunState } from "../../client/src/components/auctions/useAuctionRun.ts";

const criteria = parseCardSearch({ name: "Charizard", set: "Base Set", number: "4/102", grader: "raw", finish: "holo", edition: "unlimited" });
const at = "2026-01-01T12:00:00Z";
const base = { id: "v1|100000000001|0", title: "Sample", url: "https://example.invalid", images: [],
    price: 320, bids: 19, shipping: 8, endTime: "2026-01-01T15:00:00Z", retrievedAt: at,
    cardCondition: "Lightly played (Excellent)", auctionBids: { currentBid: 320, minimumBid: null } } as unknown as ListingDetails;
const printing = { catalogId: "sample", name: "Charizard", number: "4/102", set: "Base Set", finish: "holo", edition: "unlimited" };
const raw = (condition: string) => ({ photos: [], conditionAssessment: { condition, confidence:"medium", coverage:{front:true,back:true,surface:true} } }) as ListingReview;
const market = (code = "MP", count = 6) => ({ printing, target: { kind: "raw", condition: "any" }, sales: [],
    conditions: [{condition: code, price: 400, salesUsed: count, estimated: count < 5, windowDays: 90}] }) as unknown as CardValue;

test("photo estimate, structured seller condition and sales reference stay distinct and out of saved sightings", () => {
    const card = auctionCard(base, raw("moderately-played"), criteria, market())!;
    assert.equal(card.predicted,364);
    assert.equal(card.evidence?.photoCondition,"moderately-played");
    assert.equal(card.evidence?.sellerCondition,"lightly-played");
    assert.equal(card.evidence?.forecast,"supported");
    assert.equal(card.evidence?.salesUsed,6);
    assert.equal(card.evidence?.quoteAt,at);
    assert.equal(card.evidence?.nextSource,"calculated");
    const saved = sightingOf(card,criteria)!;
    for (const key of ["evidence","sellerCondition","quoteAt","currentBid","shipping"]) assert.ok(!(key in saved));
    const mint = auctionCard({...base,cardCondition:null},raw("mint"),criteria,market("NM"))!;
    assert.equal(mint.grade,"NM");
    assert.equal(mint.evidence?.photoCondition,"mint");
    assert.equal(mint.evidence?.sellerCondition,null);
    assert.equal(auctionCard({...base,cardCondition:"not lightly played"},raw("mint"),criteria,null)?.evidence?.sellerCondition,null);
});

test("unavailable, thin, mismatched and unproved sales cannot borrow the Near Mint price", () => {
    const read = raw("heavily-played");
    assert.equal(auctionCard(base,read,criteria,null)?.evidence?.forecast,"unavailable");
    assert.equal(auctionCard(base,read,criteria,market("NM"))?.evidence?.forecast,"insufficient");
    assert.equal(auctionCard(base,read,criteria,market("HP",4))?.evidence?.forecast,"insufficient");
    assert.equal(auctionCard(base,read,criteria,market("HP",5))?.evidence?.forecast,"supported");
    assert.equal(auctionCard(base,read,{...criteria,edition:"any"},market("HP"))?.evidence?.forecast,"printing");
    for (const change of [{set:"Base Set 2"}, {number:"4/130"}, {edition:"first-edition"}, {edition:"shadowless"},
        {finish:"reverse-holo"}, {name:"Charizard ex"}, {catalogId:"other"}]) {
        const bad = {...market(),printing:{...market().printing,...change}} as CardValue;
        assert.equal(boundValue(bad,"sample",criteria),null,JSON.stringify(change));
    }
    assert.ok(boundValue(market(),"sample",criteria));
});

test("next bid increments at boundaries, explicit minimum, opening and unknown bid counts", () => {
    for (const [price,expected] of [[0.99,1.04],[1,1.25],[4.99,5.24],[5,5.5],[25,26],[100,102.50],[250,255],
        [499.99,504.99],[500,510],[1000,1025],[2500,2550],[5000,5100]]) {
        assert.equal(nextBid({currentBid:price!,bids:1}),expected);
    }
    assert.equal(nextBid({currentBid:499.99,bids:0}),499.99);
    assert.equal(nextBid({currentBid:320,bids:19}),325);
    const open = auctionCard({...base,bids:0,shipping:0,auctionBids:{currentBid:null,minimumBid:200}},raw("moderately-played"),criteria,market())!;
    assert.equal(open.evidence?.nextSource,"listing");
    assert.equal(open.shipping,0);
    const unknown = auctionCard({...base,bids:0,shipping:null,auctionBids:{currentBid:null,minimumBid:null}},raw("moderately-played"),criteria,market())!;
    assert.equal(unknown.evidence?.nextSource,"unknown");
    assert.equal(unknown.shipping,null);
    const official = auctionCard({...base,auctionBids:{currentBid:320,minimumBid:327.50}},raw("moderately-played"),criteria,market())!;
    assert.equal(official.evidence?.nextSource,"listing");
    assert.equal(official.nextBid,327.50);
    assert.equal(official.predicted,open.predicted);
});

test("started count survives changing slots, tied auctions sort consistently and partial stops stay visible",()=>{
    const start: AuctionRunState={status:"finding",request:null,total:0,checked:0,market:undefined,auctions:[],nextEndTime:null,stopped:null,error:null};
    let s=reduceAuctionEvent(start,{type:"started",searchId:"test",found:15,at:"2026-12-21T00:00:00Z"});
    s=reduceAuctionEvent(s,{type:"checking",total:11,done:8});
    for(const id of ["b","a"])s=reduceAuctionEvent(s,{type:"auction",auction:auctionCard({...base,id},raw("moderately-played"),criteria,market())!});
    s=reduceAuctionEvent(s,{type:"done",checked:7,shown:2,nextEndTime:null,stopped:"spending-limit"});
    assert.deepEqual([s.found,s.total,s.completedSlots,s.checked],[15,11,8,7]);
    assert.deepEqual(s.auctions.map(a=>a.id),["a","b"]);
    assert.equal(auctionView(s,Date.parse(at)),"stopped");
});

test("missing price link, failed lookup, printing mismatch and thin condition have distinct causes", async () => {
    const listing = { ...base, title: "Charizard Base Set 4/102 holo unlimited", images: ["https://example.invalid/sample"],
        availability: "ACTIVE", buyingOption: "AUCTION", aspects: {}, conditionNotes: [], condition: "Ungraded", seller: null } as ListingDetails;
    const show = async (catalogId: string, get: AuctionDependencies["value"]) => {
        const events: AuctionEvent[] = [];
        let reads = 0;
        await findAuctions({criteria, catalogId, windowHours:10}, "display-fixture", e => events.push(e), new AbortController().signal, {
            async browse() { return { itemSummaries: [{ itemId: listing.id, title: listing.title,
                buyingOptions: ["AUCTION"], itemEndDate: listing.endTime! }] }; },
            async remember() {}, async summary() { return listing; }, async details() { return listing; }, sharedGalleries: () => new Set(),
            async refresh() { throw new Error("The fixture's quote is already current"); },
            async review() { return raw("moderately-played"); }, passes: () => true, now: () => new Date(at),
            snapshots: undefined, async learned() { return null; }, async strongGrade() { return null; },
            async value(...args) { reads++; return get(...args); },
        });
        assert.equal(reads, 1);
        return events.find(event => event.type === "auction")?.auction.evidence?.forecast;
    };
    assert.equal(await show("base1-4", async () => null), "unlinked");
    assert.equal(await show("pkmnprices-1", async () => { throw Error("fixture error"); }), "lookup-failed");
    assert.equal(await show("pkmnprices-1", async () => market()), "printing");
    // The stream fixture never emits a numeric prediction or reaches the recorder.
    const other = market("NM", 6);
    assert.equal(await show("pkmnprices-1", async () => ({...other,printing:{...other.printing,catalogId:"pkmnprices-1"}})), "insufficient");
    const thin = market("MP", 1);
    const audit = auctionCard(base, raw("moderately-played"), criteria, thin)!;
    assert.equal(supportedForecast(audit),null);
    assert.equal(sightingOf(audit,criteria)?.predicted,364);
});

test("time and price display fail closed, even when another amount is present", () => {
    const card = auctionCard(base, raw("moderately-played"), criteria, market())!;
    const time = Date.parse(at);
    assert.equal(quoteStatus(card, time + 300_000), null);
    assert.equal(quoteStatus(card, time + 300_001), "Bids may have changed");
    assert.equal(quoteStatus(card, time - 1), "Bid time unavailable");
    assert.equal(quoteStatus({...card, evidence:undefined}, time), "Bid time unavailable");
    assert.equal(supportedForecast({...card, evidence:undefined}), null);
    assert.equal(supportedForecast({...card, predicted:0}), null);
    assert.equal(supportedForecast({...card, range:{low:501, high:500}})?.range, null);
    assert.equal(supportedForecast(auctionCard(base, raw("moderately-played"), criteria, market("MP", 4))!), null);
    const graded = {...criteria, grader:"PSA" as const, grade:"8"};
    const sold = {...market(), target:{kind:"graded", grader:"PSA", grade:"8", qualifier:null},
        estimate:{price:420, estimated:false, salesUsed:7, windowDays:90}} as CardValue;
    const label = {grader:"PSA",grade:"8",photoIndex:1,finish:"holo",edition:"unlimited"} as const;
    const slab = auctionCard(base, {slabLabel:label} as ListingReview, graded, sold)!;
    assert.equal(slab.evidence?.photoCondition, null);
    assert.equal(slab.evidence?.sellerCondition, null);
    assert.equal(supportedForecast(slab)?.amount, 382);
    for (const slabLabel of [undefined,{...label,grader:"CGC"},{...label,grade:"7"},{...label,edition:"first-edition"},
        {...label,finish:"reverse-holo"}]) {
        assert.equal(supportedForecast(auctionCard(base,{slabLabel} as ListingReview,graded,sold)!), null);
    }
    // Without a dated sale, a limited sample cannot say how far back it reaches.
    const undatedSample = {...market(),salesCoverage:{sampled:20,complete:false}};
    assert.equal(supportedForecast(auctionCard(base,raw("moderately-played"),criteria,undatedSample)!), null);
    const undated = market();
    undated.conditions[0]!.windowDays = null;
    assert.equal(supportedForecast(auctionCard(base,raw("moderately-played"),criteria,undated)!), null);
});

test("a mixed listing cannot turn its Buy It Now price into a bid when the count is absent or zero", () => {
    for (const bidCount of [0, undefined]) {
        const terms = auctionBidTerms({bidCount, minimumPriceToBid:{currency:"USD",value:"5.00"}});
        const listing = {...base, price:100, bids:bidCount ?? 0, auctionBids:terms};
        const row = auctionCard(listing,raw("moderately-played"),criteria,market())!;
        const bid = displayBid(row, Date.parse(at));
        assert.equal(bid.amount,5);
        assert.equal(bid.label,"Minimum bid");
        assert.equal(bid.count,null);
        assert.equal(bid.next,null);
        assert.equal(displayBid(row,Date.parse(at)+300_001).amount,null);
        const missing = auctionCard({...listing,auctionBids:auctionBidTerms({bidCount})},raw("moderately-played"),criteria,market())!;
        assert.equal(displayBid(missing,Date.parse(at)).amount,null);
    }
});

test("display preserves a reported zero, an omitted count and a positive count from Browse", async () => {
    for (const [index, count] of [0, undefined, 3].entries()) {
        const id = `v1|${100000000020 + index}|0`;
        await rememberSearchSummaries([{ itemId: id, title: "Sample", buyingOptions: ["AUCTION"],
            image: { imageUrl: "https://i.ebayimg.com/images/g/fixture/s-l1600.jpg" }, itemWebUrl: "https://example.invalid",
            itemEndDate: base.endTime, price: { currency: "USD", value: "100" }, currentBidPrice: { currency: "USD", value: "50" },
            ...(count !== undefined && { bidCount: count }), minimumPriceToBid: { currency: "USD", value: "51" } }]);
        const details = (await searchSummaryDetails(id))!;
        const result = auctionCard(details, raw("near-mint"), criteria, null)!;
        assert.equal(displayBid(result, Date.parse(details.retrievedAt!)).count, count ?? null);
    }
});

test("an auction nobody has bid on shows its starting price, however eBay leaves the count out", async () => {
    // Shapes eBay returned on Dec 24 2026. A search result says bidCount 0 and leaves the minimum out; a full read
    // leaves bidCount out and says no bidders. Both give the starting price as currentBidPrice. 152 is a Buy It Now price.
    const usd = (value: string) => ({ currency: "USD", value });
    const shapes = [{ bidCount: 0 }, { uniqueBidderCount: 0, minimumPriceToBid: usd("100.00") }];
    for (const [index, shape] of shapes.entries()) {
        const id = `v1|${100000000030 + index}|0`;
        await rememberSearchSummaries([{ itemId: id, title: "Sample", buyingOptions: ["FIXED_PRICE", "AUCTION"],
            image: { imageUrl: "https://i.ebayimg.com/images/g/fixture/s-l1600.jpg" }, itemWebUrl: "https://example.invalid",
            itemEndDate: base.endTime, price: usd("152.00"), currentBidPrice: usd("100.00"), ...shape }]);
        const details = (await searchSummaryDetails(id))!, seen = Date.parse(details.retrievedAt!);
        assert.deepEqual(details.auctionBids, { currentBid: null, minimumBid: 100 });
        const card = auctionCard(details, raw("moderately-played"), criteria, market())!;
        assert.equal(card.nextBid, 100);
        assert.deepEqual(displayBid(card, seen), { label: "Starting price", amount: 100, next: null, count: 0, status: null });
        assert.deepEqual(displayBid(card, seen + 300_001), { label: "Starting price", amount: 100, next: null, count: 0, status: "Bids may have changed" });
    }
    // Bidders but no count: bidding has started, so nothing is called a starting price.
    assert.equal(auctionBidTerms({ uniqueBidderCount: 2, currentBidPrice: usd("100.00") }).currentBid, 100);
});

test("a busy card's limited sample still supports an estimate, and says how many days it covers", () => {
    const busy = (sales: string[], count = 13) => ({ ...market("MP", count), checkedAt: "2026-12-23T21:30:00Z",
        sales: sales.map(soldOn => ({ soldOn })), salesCoverage: { sampled: 180, complete: false } }) as unknown as CardValue;
    const read = raw("moderately-played");
    const card = auctionCard(base, read, criteria, busy(["2026-12-22", "2026-12-14"]))!;
    assert.equal(card.evidence?.forecast, "supported");
    assert.equal(supportedForecast(card)?.amount, 364);
    assert.deepEqual([card.evidence?.salesUsed, card.evidence?.windowDays], [13, 10]);
    // Never a longer reach than the window the sales were counted in, and still never on too few sales.
    assert.equal(auctionCard(base, read, criteria, busy(["2026-05-01"]))!.evidence?.windowDays, 90);
    assert.equal(supportedForecast(auctionCard(base, read, criteria, busy(["2026-12-14"], 4))!), null);
    assert.equal(auctionCard(base, read, criteria, busy(["2026-12-14"], 4))!.evidence?.forecast, "insufficient");
});
