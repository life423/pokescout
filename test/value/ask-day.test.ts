import test from "node:test";
import assert from "node:assert/strict";
import type { CardPrinting } from "../../shared/market-value.ts";
import { summarizeAsks } from "../../server/value/ask-day.ts";
import type { ObservedAsk } from "../../server/value/ask-evidence.ts";

const card: CardPrinting = { catalogId: "pkmnprices-123", cardId: 123, name: "Blastoise", number: "2/102",
    set: "Base Set", finish: "holo", edition: "unlimited", variant: "Holofoil", image: null };
const asOf = "2026-06-21T10:00:00Z", quote = "2026-06-21T09:59:00Z";
function offer(i: number, price = 230): ObservedAsk {
    return { id: String(200000000000 + i), seller: "shop" + i, price, total: price, shipping: 0, band: "NM",
        quotedAt: quote, observedAt: quote, eligible: true, photoVerified: true, photos: ["front" + i, "back" + i],
        format: "fixed", currency: "USD", available: true, source: "final-read", printing: card,
        language: "en", destination: "local" };
}
const input = () => ({ printing: card, condition: "NM" as const, asOf, destination: "local", mode: "market" as const, asks: [] as ObservedAsk[] });

test("the ask summary uses all checked sellers, one cheapest delivered copy each, and no identifying fields", () => {
    const offers = [offer(1,100), offer(2,110), offer(3,200), offer(4,400), offer(5,600),
        {...offer(6,80),seller:" SHOP1 ",shipping:25,total:105},
        {...offer(7,70),shipping:50,total:120}, {...offer(8,40),band:"LP" as const},
        {...offer(9,50),eligible:false}, {...offer(10,45),shipping:null}];
    const r = summarizeAsks({...input(),asks:offers});
    assert.ok(r);
    assert.equal(r.sellers,6);
    assert.equal(r.lowest,100);
    assert.equal(r.middle,155);
    assert.deepEqual(r,summarizeAsks({...input(),asks:[...offers].reverse()}));
    assert.doesNotMatch(JSON.stringify(r),/shop|front1|200000000001|destination|photo|shipping|seller_key|image|local|itemId/i);
    assert.deepEqual(Object.keys(r.printing).sort(),["catalogId","edition","finish","name","number","set","variant"]);
    assert.equal(summarizeAsks({...input(),asks:[{...offer(1),available:false}]}),null);
});

test("the ask summary keeps auctions, unknown shipping, other printings and unchecked copies out, and never writes a zero", () => {
    const good = offer(1,100), run = (...asks: ObservedAsk[]) => summarizeAsks({...input(),asks});
    for (const change of [{format:"auction"},{shipping:null},{photoVerified:false},{eligible:false},{seller:""},{band:"MP"},
        {total:75},{currency:"CAD"},{printing:{...card,edition:"first-edition"}},{printing:{...card,finish:"reverse-holo"}}] as Partial<ObservedAsk>[]) {
        const bad = {...offer(2,60),...change};
        assert.equal(run(bad),null,JSON.stringify(change));
        assert.deepEqual([run(good,bad)?.lowest,run(good,bad)?.sellers],[100,1],JSON.stringify(change));
    }
    assert.equal(run(),null);
    assert.equal(summarizeAsks({...input(),condition:"any",asks:[good]}),null);
});

test("Mint copies count as Near Mint and also on their own", () => {
    const asks = [offer(1, 100), { ...offer(2, 130), mint: true }, { ...offer(3, 60), band: "LP" as const }];
    const run = (condition: "NM" | "Mint") => summarizeAsks({ ...input(), condition, asks });
    assert.deepEqual([run("NM")?.lowest, run("NM")?.sellers], [100, 2]);
    assert.deepEqual([run("Mint")?.condition, run("Mint")?.lowest, run("Mint")?.sellers], ["Mint", 130, 1]);
    assert.equal(summarizeAsks({ ...input(), condition: "Mint", asks: asks.slice(0, 1) }), null);
});

test("lowest is the copy cheapest delivered, and middle is the median seller's item price", () => {
    // Shipping makes the 90 copy dearer than the 95 one. The delivered totals are kept beside the item prices.
    const asks = [{...offer(1,90),shipping:12,total:102}, offer(2,95), offer(3,140)];
    const r = summarizeAsks({...input(),asks});
    assert.deepEqual([r?.lowest,r?.middle,r?.sellers],[95,95,3]);
    assert.deepEqual([r?.lowestTotal,r?.middleTotal],[95,102]);
    assert.equal(summarizeAsks({...input(),asks:asks.slice(0,2)})?.middle,92.5);
});

test("blank and Unlimited editions share an ask day; alternate photo sizes are one copy", () => {
    const ordinary = { ...card, edition: null };
    const blank = { ...input(), printing: ordinary, asks: [offer(1, 110)] };
    const explicit = { ...input(), asks: [{ ...offer(1, 110), printing: ordinary }] };
    assert.deepEqual(summarizeAsks(blank), summarizeAsks(explicit));
    const photo = "https://i.ebayimg.com/images/g/Shared";
    const duplicate = [offer(1), offer(2)].map((a, i) => ({
        ...a, photos: [photo + "/s-l" + (i ? 1600 : 300) + ".jpg", "back" + i],
    }));
    assert.equal(summarizeAsks({ ...input(), asks: duplicate }), null);
});

test("a price from the search page counts for an hour, then it's too old", () => {
    const seen = (time: string) => summarizeAsks({ ...input(), asks: [{ ...offer(1, 100), source: "summary", quotedAt: time }] });
    assert.equal(seen("2026-06-21T09:00:00Z")?.lowest, 100);
    assert.equal(seen("2026-06-21T08:59:00Z"), null);
});

test("a day also says how long its copies have sat unsold, from the ones eBay dates", () => {
    const listed = (i: number, price: number, listedAt?: string | null) => ({ ...offer(i, price), listedAt });
    const run = (...asks: ObservedAsk[]) => { const r = summarizeAsks({ ...input(), asks }); return [r?.lowestDays, r?.middleDays, r?.daysKnown]; };
    assert.deepEqual(run(listed(1, 100, "2026-06-11T09:00:00Z"), listed(2, 110, "2026-06-20T11:00:00Z"), listed(3, 120, "2026-06-01T10:00:00Z")), [10, 10, 3]);
    // No date, an unreadable one and one after the search are all unknown, never zero.
    assert.deepEqual(run(listed(1, 100), listed(2, 110, "soon"), listed(3, 120, "2026-06-22T10:00:00Z")), [null, null, 0]);
    assert.deepEqual(run(listed(1, 100, null), listed(2, 110, "2026-06-19T10:00:00Z")), [null, 2, 1]);
});
