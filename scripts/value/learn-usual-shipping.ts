import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { curveAt } from "../../shared/usual-shipping.ts";
import { behind, drawCurve, fitShipping, shippingPoints, type ShippingSeen } from "../../server/value/usual-shipping-fit.ts";

// Learns the usual shipping at each price from saved listings and checks it on cards it didn't learn from.
//   node --import tsx scripts/value/learn-usual-shipping.ts --asks asks.ndjson.gz [--by item] [--save]
// One listing a line: itemId, cardId, itemPrice, shipping (null when eBay gave none), currency, buyingOption, and worth when known.
// It learns against the card's worth, or with "--by item" against the asking price. Only the learned line is saved, never a listing.

interface Ask { itemId: string; cardId: string | number; itemPrice: number; shipping: number | null; currency?: string | null; buyingOption?: string | null; worth?: number | null; seenAt?: string }

const option = (name: string): string | undefined => {
    const at = process.argv.indexOf(`--${name}`);
    return at < 0 ? undefined : process.argv[at + 1];
};
const path = option("asks"), byItem = option("by") === "item";
if (!path) throw new Error("--asks is missing.");
const bytes = readFileSync(path);
const read: Ask[] = (path.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
// An auction's shipping is set for a price nobody knows yet, and a price in other money isn't ours to compare.
const asks = read.filter(ask => (ask.currency ?? "USD") === "USD" && !/^auction$/i.test(ask.buyingOption ?? "") && ask.itemPrice > 0)
    .sort((a, b) => (a.seenAt ?? "") < (b.seenAt ?? "") ? -1 : 1);
const priceOf = (ask: Ask) => byItem ? ask.itemPrice : ask.worth ?? 0;
const rows = asks.filter(ask => priceOf(ask) > 0).map((ask): ShippingSeen => ({ card: String(ask.cardId), itemId: ask.itemId, price: priceOf(ask), shipping: ask.shipping }));

const fit = fitShipping(rows), points = shippingPoints(rows), money = (value: number) => `$${value.toFixed(2)}`;
console.log(`${read.length} rows, ${rows.length} usable, ${fit.listings} listings with a quoted amount, ${fit.cards} cards, ${fit.free} free, ${fit.unknown} unknown, middle ${money(fit.middle)}`);
console.log("points  squared miss on cards left out");
for (const score of fit.scores) {
    const { gap, margin } = behind(score, fit.best);
    console.log(`${String(score.points).padStart(6)}  ${score.error.toFixed(3)}, ${gap.toFixed(3)} behind the best (give or take ${margin.toFixed(3)})${score.points === fit.chosen ? "  chosen" : ""}`);
}
console.log(fit.curve.map(point => `${money(point.price)}: ${money(point.shipping)}`).join("   "));

// Every card is priced by a line drawn without it.
const cards = [...new Set(points.map(point => point.card))].sort(), without = new Map(cards.map(card => [card, drawCurve(points.filter(point => point.card !== card), fit.chosen)]));
const mean = (values: number[], weights: number[]) => values.reduce((sum, value, index) => sum + value * weights[index]!, 0) / weights.reduce((sum, weight) => sum + weight, 0);
console.log("\nprice          listings  cards  real average  line, card left out");
for (const [low, high] of [[0, 10], [10, 20], [20, 50], [50, 100], [100, 250], [250, Infinity]] as const) {
    const part = points.filter(point => Math.exp(point.x) >= low && Math.exp(point.x) < high), weights = part.map(point => point.weight);
    if (part.length) console.log([`${low} to ${high}`.padEnd(14), String(part.length).padStart(8), String(new Set(part.map(point => point.card)).size).padStart(6),
        money(mean(part.map(point => point.y), weights)).padStart(13), money(mean(part.map(point => curveAt(without.get(point.card)!, Math.exp(point.x))), weights)).padStart(20)].join(" "));
}

const compared = asks.filter(ask => ask.worth && ask.shipping !== null && without.has(String(ask.cardId)));
if (compared.length) {
    const share = (below: (ask: Ask & { worth: number; shipping: number }) => boolean) => `${(100 * compared.filter(ask => below(ask as never)).length / compared.length).toFixed(1)}%`;
    console.log(`\nCopies below their worth, of ${compared.length}: ${share(ask => ask.itemPrice + ask.shipping < ask.worth)} today, ` +
        `${share(ask => ask.itemPrice + ask.shipping < ask.worth + curveAt(without.get(String(ask.cardId))!, ask.worth))} with the usual shipping, ${share(ask => ask.itemPrice < ask.worth)} with shipping left out of both`);
}
const seen = asks.map(ask => ask.seenAt ?? "").filter(Boolean);
const learned = { seenThrough: seen.at(-1)?.slice(0, 10) ?? null, against: byItem ? "item" : "worth", listings: fit.listings, cards: fit.cards,
    curve: fit.curve.map(({ price, shipping }) => ({ price: Math.round(price * 100) / 100, shipping: Math.round(shipping * 100) / 100 })) };
console.log(`\n${JSON.stringify(learned, null, 4)}`);
if (process.argv.includes("--save")) writeFileSync(new URL("../../shared/usual-shipping.json", import.meta.url), `${JSON.stringify(learned, null, 4)}\n`);
