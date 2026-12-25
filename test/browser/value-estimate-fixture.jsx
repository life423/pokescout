import { createRoot } from "react-dom/client";
import { CardValuePanel } from "../../client/src/components/value/CardValue";
import { pokescoutPrice } from "../../shared/pokescout-price.ts";
import "../../client/src/styles/tokens.css";
import "../../client/src/styles/base.css";

// The Value panel over made-up data, for working on Pokescout's line. The card doesn't exist, no price is real, and
// every request is answered here, so nothing reaches a server.

const TODAY = "2026-12-20", DAY = 86_400_000;
const dayAgo = back => new Date(Date.parse(TODAY) - back * DAY).toISOString().slice(0, 10);
const FACTOR = { any: .82, NM: 1.35, LP: 1, MP: .74, HP: .55, DMG: .4 };
const trend = back => 400 - back * .55 + 14 * Math.sin(back / 9) + 5 * Math.sin(back / 2.3);
const history = (condition, days) => Array.from({ length: days + 1 }, (_, back) => ({ date: dayAgo(back), price: (trend(back) + 28) * FACTOR[condition] }));

/** How many days ago each case's copies sold. */
const CASES = {
    full: Array.from({ length: 150 }, (_, i) => Math.floor(i * .6 + i * i % 7 / 4)),
    sparse: [4, 23, 51, 78],
    unsold: [],
    // Six sales in ten days from a feed that reaches back no further, inside a price window of 180 days.
    "short-sample": [1, 3, 4, 7, 8, 10],
};
/** How each sale sold, for the auction and Buy It Now chart: 9 auctions, 27 Buy It Now (9 of them accepted offers) and 9 unknown, or only 3 auctions. */
const TYPES = { types: ["fixed_price", "auction", "best_offer_accepted", "fixed_price", null], "few-auctions": ["fixed_price"] };
CASES.types = CASES["few-auctions"] = Array.from({ length: 45 }, (_, i) => i * 2);
const caseName = new URLSearchParams(location.search).get("case");
const saleTypeOf = i => caseName === "few-auctions" && i < 3 ? "auction" : TYPES[caseName] ? TYPES[caseName][i % TYPES[caseName].length] : "fixed_price";
/** These arrive the way the server streams them: the sales first, then the market price and our price with it. */
const streamed = caseName?.startsWith("stream");
const saleDays = CASES[caseName] ?? (streamed ? CASES.sparse : CASES.full);

const printing = { catalogId: "synthetic", name: "Sample Dragon", set: "Synthetic Set", number: "1/100", finish: "holo", edition: null, image: null };
/** One case has a Near Mint and Lightly Played market price ten times too high, from today. In another every market price is
 * five times what copies sell for, so only the sales can tell. */
const wrongBy = condition => caseName === "wrong-price" && (condition === "NM" || condition === "LP") ? 10 : caseName === "over-sales" ? 5 : 1;
const tcgplayer = ["NM", "LP", "MP", "HP", "DMG"].map(condition => ({ condition, price: (trend(0) + 28) * FACTOR[condition] * wrongBy(condition), asOf: TODAY }));
function value(target) {
    const factor = target.kind === "raw" ? FACTOR[target.condition] : 2.4;
    const sales = saleDays.map((back, i) => ({ id: i, counted: true, condition: target.condition === "any" ? "LP" : target.condition, conditionFrom: "title", title: "Synthetic sale " + (i + 1),
        price: Math.round((trend(back) + (i * 7 % 11 - 5) * 3) * factor * (saleTypeOf(i) === "auction" ? .8 : 1) * 100) / 100, soldOn: dayAgo(back), saleType: saleTypeOf(i), url: null }));
    const market = target.kind === "raw" && target.condition !== "any" ? tcgplayer.find(row => row.condition === target.condition).price / wrongBy(target.condition) : null;
    // One case has no sales in the condition asked for and no market price for it, but sales in others.
    if (caseName === "other-conditions" && target.condition === "LP") return { printing, pokescout: null, tcgplayer, target, sales: [], anyConditionSaleIds: [], mix: { MP: 1 }, notes: [], checkedAt: TODAY + "T12:00:00Z",
        conditions: [["any", 21], ["NM", 0], ["LP", 0], ["MP", 12], ["HP", 1], ["DMG", 8]].map(([condition, salesUsed]) => ({ condition, salesUsed, price: salesUsed ? 10 : null, estimated: true, windowDays: 90 })),
        estimate: { price: null, estimated: true, basis: "", salesUsed: 0, inCondition: 0, windowDays: null } };
    // And one where sales in the conditions beside it can price it.
    if (caseName === "nearby" && target.condition === "LP") return { printing, pokescout: pokescoutPrice(target, [], TODAY, null, { price: 412.5, lastSale: TODAY, from: [{ condition: "MP", sales: 15 }, { condition: "NM", sales: 9 }] }), tcgplayer, target, sales: [], anyConditionSaleIds: [], mix: { MP: 1 }, notes: [],
        checkedAt: TODAY + "T12:00:00Z", conditions: [], estimate: { price: null, estimated: true, basis: "", salesUsed: 0, inCondition: 0, windowDays: null } };
    return { printing, pokescout: pokescoutPrice(target, sales, TODAY, market), tcgplayer: target.kind === "raw" ? tcgplayer : [], target, sales, anyConditionSaleIds: [], mix: { LP: 1 },
        conditions: caseName === "over-sales" ? tcgplayer.map(({ condition }) => ({ condition, price: trend(0) * FACTOR[condition], estimated: false, salesUsed: sales.length, windowDays: 90 })) : [], notes: [], checkedAt: TODAY + "T12:00:00Z",
        estimate: { price: trend(0) * factor, estimated: sales.length < 10, basis: "", salesUsed: sales.length, inCondition: sales.length, windowDays: caseName === "short-sample" ? 180 : 90 },
        ...caseName === "short-sample" ? { salesCoverage: { sampled: 120, complete: false } } : {} };
}
function valueStream(target) {
    const { pokescout, ...rest } = value(target), send = part => new TextEncoder().encode(JSON.stringify(part) + "\n");
    return new Response(new ReadableStream({ start(stream) {
        stream.enqueue(send({ value: { ...rest, pokescout: { ...pokescout, price: 1.23 } } }));
        // The newer report puts every TCGplayer price a tenth higher.
        window.finish = () => { stream.enqueue(send({ sold: [], pokescout, tcgplayer: tcgplayer.map(row => ({ ...row, price: row.price * 1.1 })) })); stream.close(); };
        if (target.condition === "any" || target.kind === "graded") window.finish();
    } }), { headers: { "Content-Type": "application/x-ndjson" } });
}
const answers = {
    "/api/value/prices": () => ({ printing, tcgplayer }),
    "/api/value/history": query => ({ days: history(query.get("condition"), Number(query.get("days"))).map(day => day.date === TODAY ? { ...day, price: day.price * wrongBy(query.get("condition")) } : day) }),
    "/api/value/volume": () => ({ days: saleDays.map(back => ({ date: dayAgo(back), sales: 1 + back % 4, median: trend(back) * FACTOR.any })) }),
    "/api/value": (_, body) => value(body.target),
};
window.fetch = async (url, init) => {
    const { pathname, searchParams } = new URL(url, location.origin);
    if (pathname === "/api/value") { const { target, remember } = JSON.parse(init.body); if (remember) (window.saved ??= []).push(target.condition); }
    if (!answers[pathname]) throw new Error("The fixture has no answer for " + pathname);
    // Long enough to see the page wait.
    if (caseName === "slow") await new Promise(resolve => setTimeout(resolve, 400));
    if (streamed && pathname === "/api/value") return valueStream(JSON.parse(init.body).target);
    if (caseName === "no-volume" && pathname === "/api/value/volume") return Response.json({ error: "Unavailable" }, { status: 503 });
    return Response.json(answers[pathname](searchParams, init?.body && JSON.parse(init.body)));
};

createRoot(document.querySelector("main")).render(<>
    <p style={{ marginBottom: 16, color: "var(--text-muted)", fontSize: "var(--text-sm)" }}>Prototype with synthetic data. No real card, sale, offer or price.</p>
    <CardValuePanel catalogId="synthetic" finish="holo" initialTarget={caseName === "scan" ? undefined : { kind: "raw", condition: "LP" }} remember />
</>);
