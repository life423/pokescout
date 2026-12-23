import { createRoot } from "react-dom/client";
import { CardValuePanel } from "../../client/src/components/CardValue";
import "../../client/src/styles/tokens.css";
import "../../client/src/styles/base.css";

// The Value panel over made-up data, for working on Pokescout's line. The card doesn't exist, no price is real, and
// every request is answered here, so nothing reaches a server. The estimates are shapes to draw, not a pricing method.

const TODAY = "2026-12-20", DAY = 86_400_000;
const dayAgo = back => new Date(Date.parse(TODAY) - back * DAY).toISOString().slice(0, 10);
const FACTOR = { any: .82, NM: 1.35, LP: 1, MP: .74, HP: .55, DMG: .4 };
const trend = back => 400 - back * .55 + 14 * Math.sin(back / 9) + 5 * Math.sin(back / 2.3);
const history = (condition, days) => Array.from({ length: days + 1 }, (_, back) => ({ date: dayAgo(back), price: (trend(back) + 28) * FACTOR[condition] }));

/** How many days ago each case has an estimate, and how many live offers were checked (0 is sales only). */
const CASES = {
    full: { sales: Array.from({ length: 150 }, (_, i) => Math.floor(i * .6 + i * i % 7 / 4)), offersOn: back => back > 88 || (back >= 24 && back <= 33) || (back >= 58 && back <= 61) ? null : back <= 9 ? 3 + back % 4 : back === 45 || (back >= 70 && back <= 74) ? 2 : 0 },
    sparse: { sales: [4, 23, 51, 78], offersOn: back => ({ 3: 1, 4: 0, 5: 0, 23: 0, 24: 0, 50: 2, 78: 0 })[back] ?? null },
    ended: { sales: Array.from({ length: 60 }, (_, i) => Math.floor(i * 1.5)), offersOn: back => back < 40 ? null : back < 48 ? 2 : 0 },
    none: { sales: Array.from({ length: 30 }, (_, i) => i * 3), offersOn: () => null },
};
// Six sales in ten days from a feed that reaches back no further, inside a price window of 180 days.
CASES["short-sample"] = { sales: [1, 3, 4, 7, 8, 10], offersOn: () => 0 };
/** How each sale sold, for the auction and Buy It Now chart: 9 auctions, 27 Buy It Now (9 of them accepted offers) and 9 unknown, or only 3 auctions. */
const TYPES = { types: ["fixed_price", "auction", "best_offer_accepted", "fixed_price", null], "few-auctions": ["fixed_price"] };
CASES.types = CASES["few-auctions"] = { sales: Array.from({ length: 45 }, (_, i) => i * 2), offersOn: () => 0 };
const saleTypeOf = i => caseName === "few-auctions" && i < 3 ? "auction" : TYPES[caseName]?.[i % TYPES[caseName].length] ?? null;
const caseName = new URLSearchParams(location.search).get("case");
const fromResponse = caseName?.startsWith("response");
const lateSources = caseName === "response-late-sources";
const { sales: saleDays, offersOn } = lateSources ? { ...CASES.sparse, sales: [4, 23] }
    : fromResponse ? CASES.sparse : CASES[caseName] ?? CASES.full;

const printing = { catalogId: "synthetic", name: "Sample Dragon", set: "Synthetic Set", number: "1/100", finish: "holo", edition: null, image: null };
const tcgplayer = ["NM", "LP", "MP", "HP", "DMG"].map(condition => ({ condition, price: (trend(0) + 28) * FACTOR[condition], asOf: TODAY }));
function value(target) {
    const factor = target.kind === "raw" ? FACTOR[target.condition] : 2.4;
    const sales = saleDays.map((back, i) => ({ id: i, counted: true, condition: target.condition === "any" ? "LP" : target.condition, conditionFrom: "title", title: "Synthetic sale " + (i + 1),
        price: Math.round((trend(back) + (i * 7 % 11 - 5) * 3) * factor * (saleTypeOf(i) === "auction" ? .8 : 1) * 100) / 100, soldOn: dayAgo(back), saleType: saleTypeOf(i), url: null }));
    return { printing, tcgplayer: target.kind === "raw" ? tcgplayer : [], target, sales, anyConditionSaleIds: [], conditions: [], mix: { LP: 1 }, notes: [], checkedAt: TODAY + "T12:00:00Z",
        estimate: { price: trend(0) * factor, estimated: sales.length < 10, basis: "", salesUsed: sales.length, inCondition: sales.length, windowDays: caseName === "short-sample" ? 180 : 90 },
        ...caseName === "short-sample" ? { salesCoverage: { sampled: 120, complete: false } } : {} };
}
function valueStream(target) {
    // These cases exercise the production response contract without passing the prototype callback.
    const days = target.kind !== "raw" || target.condition === "any" ? undefined
        : target.condition !== "LP" ? []
        : caseName === "response-single" ? [{ date: TODAY, price: 125.25, evidence: "sales" }]
        : [{ date: dayAgo(50), price: 381.25, evidence: "sales" },
            { date: TODAY, price: 409.15, evidence: "sales", salesUsed: 2, lastSale: "2026-12-16" },
            { date: dayAgo(-1), price: 9500, evidence: "sales" }];
    const primary = { ...value(target), pokescoutDays: days };
    return new Response(JSON.stringify({ value: primary }) + "\n" + JSON.stringify({ sold: [] }) + "\n",
        { headers: { "Content-Type": "application/x-ndjson" } });
}
const answers = {
    "/api/value/prices": () => ({ printing, tcgplayer }),
    "/api/value/history": query => ({ days: history(query.get("condition"), lateSources ? 23 : Number(query.get("days"))) }),
    "/api/value/volume": () => ({ days: saleDays.map(back => ({ date: dayAgo(back), sales: 1 + back % 4, median: trend(back) * FACTOR.any })) }),
    "/api/value": (_, body) => value(body.target),
};
window.fetch = async (url, init) => {
    const { pathname, searchParams } = new URL(url, location.origin);
    if (!answers[pathname]) throw new Error("The fixture has no answer for " + pathname);
    if (fromResponse && pathname === "/api/value") return valueStream(JSON.parse(init.body).target);
    if (caseName === "response-no-volume" && pathname === "/api/value/volume") return Response.json({ error: "Unavailable" }, { status: 503 });
    return Response.json(answers[pathname](searchParams, init?.body && JSON.parse(init.body)));
};

const estimatesFor = target => Array.from({ length: 366 }, (_, back) => back).flatMap(back => {
    const offers = offersOn(back), price = (trend(back) - 26 + 4 * Math.sin(back / 3)) * (target.kind === "raw" ? FACTOR[target.condition] : 2.4);
    return offers === null ? [] : [{ date: dayAgo(back), price, ...offers ? { evidence: "offers", offers } : { evidence: "sales" } }];
});

createRoot(document.querySelector("main")).render(<>
    <p style={{ marginBottom: 16, color: "var(--text-muted)", fontSize: "var(--text-sm)" }}>Prototype with synthetic data. No real card, sale, offer or price.</p>
    <CardValuePanel showEstimates={!caseName?.startsWith("response-off")} catalogId="synthetic" finish="holo" initialTarget={{ kind: "raw", condition: "LP" }} {...fromResponse ? {} : { estimatesFor }} />
</>);
