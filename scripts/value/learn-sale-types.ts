import { readFileSync, writeFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import type { CheckedSale, SaleType } from "../../shared/market-value.ts";
import { SELLING_KINDS } from "../../shared/sale-type-prices.ts";
import { daysBetween, weightedMedian, WINDOWS } from "../../shared/sale-price.ts";
import { AUCTION_FACTOR } from "../../shared/auctions/predict.ts";
import { US_SALES_ENOUGH } from "../../server/value/clean.ts";
import { marketValue, netProceeds } from "../../shared/price-basis.ts";
import { averageRange, cardWeights, fitAuctionAverage, fitKinds, fitOffers, gain, PLAIN_RULES, scoreKind, type PastSale } from "../../server/value/sale-type-fit.ts";

// Learns how far straight Buy It Now sales, accepted offers and auctions land from our price, and checks it on sales it didn't learn from.
//   node --import tsx scripts/value/learn-sale-types.ts --rows rows2.json --sales past-sales.json.gz --until 2026-12-22 [--leave-out ids.json] [--save]
// `sales` may hold only sales that passed the product checks (wrong cards, lots and duplicates out). `rows` holds each past sale with the price we would have given the day before, `sales` each card's checked sales. Saved files only:
// nothing is looked up. Only the learned numbers go into the app, never a sale.

interface Row { card: string; variant: string; modern: boolean; c: string; day: string; id: number; p: number; live: number | null }
interface Line { kind: "raw" | "graded"; catalogId: string; variant: string; sales: (CheckedSale & { titleRead?: boolean })[] }
type Tested = PastSale & { condition: string };

const option = (name: string): string | undefined => {
    const at = process.argv.indexOf(`--${name}`);
    return at < 0 ? undefined : process.argv[at + 1];
};
const need = (name: string): string => {
    const value = option(name);
    if (!value) throw new Error(`--${name} is missing.`);
    return value;
};
const read = (path: string) => {
    const bytes = readFileSync(path);
    return JSON.parse((path.endsWith(".gz") ? gunzipSync(bytes) : bytes).toString("utf8"));
};
const keyOf = (card: string, variant: string) => `${card.replace("pkmnprices-", "")}|${variant}`;

const until = need("until"), leaveOut = option("leave-out");
const leftOut = new Set<number>(leaveOut ? read(leaveOut) : []);
const ungraded = (read(need("sales")).lines as Line[]).filter(line => line.kind === "raw");
const lines = new Map(ungraded.map(line => [keyOf(line.catalogId, line.variant), line.sales.filter(sale => sale.titleRead !== false && !leftOut.has(sale.id))]));
/** Check value's own rule: once enough US sellers sold copies in its longest window, sales from abroad are left out. */
const homeFirst = (sales: CheckedSale[], day: string) =>
    sales.filter(sale => sale.sellerCountry === "US" && daysBetween(sale.soldOn, day) <= WINDOWS.at(-1)!).length >= US_SALES_ENOUGH ? sales.filter(sale => !sale.sellerCountry || sale.sellerCountry === "US") : sales;
const seen = new Set<number>(), rows: Tested[] = [];
for (const row of read(need("rows")) as Row[]) {
    if (row.live === null || row.day > until || leftOut.has(row.id) || seen.has(row.id)) continue;
    const all = lines.get(keyOf(row.card, row.variant)) ?? [], sale = all.find(one => one.id === row.id);
    if (!sale?.saleType) continue;
    seen.add(row.id);
    rows.push({ card: row.card, era: row.modern ? "modern" : "older", kind: sale.saleType, day: row.day, actual: row.p, market: row.live, condition: row.c,
        before: homeFirst(all.filter(one => one.condition === row.c && one.soldOn < row.day), row.day) });
}
if (!rows.length) throw new Error("No past sale could be matched.");

/** The auction page's own fixed share, the one an auction rule has to beat. */
const flat = Math.log(AUCTION_FACTOR), TODAY = { ...PLAIN_RULES, auction: { ...PLAIN_RULES.auction, usual: { older: flat, modern: flat } } };
const percent = (value: number) => `${(value * 100).toFixed(1)}%`, points = (value: number) => (value * 100).toFixed(2);
function report(title: string, tested: Tested[], rules: ReturnType<typeof fitKinds>) {
    console.log(`\n${title}`);
    for (const kind of SELLING_KINDS) for (const [name, one] of [["our price", PLAIN_RULES], ...(kind === "auction" ? [["today", TODAY] as const] : []), ["by kind", rules]] as const) {
        const score = scoreKind(tested, kind, one);
        if (score) console.log([kind.padEnd(20), name.padEnd(10), `${score.sales} sales`, `${score.cards} cards`, `typical ${percent(score.typical)}`, `log miss ${points(score.logMiss)}`,
            `lean ${percent(score.lean)}`, `25%+ over ${percent(score.over25)}`, `9 in 10 within ${percent(score.ninetieth)}`, `$${score.dollars.toFixed(2)}`].join("  "));
    }
    for (const kind of SELLING_KINDS) {
        const { gain: by, low, high } = gain(tested, kind, TODAY, rules);
        console.log(`${kind}: log miss lower by ${points(by)} (95 in 100: ${points(low)} to ${points(high)})`);
    }
}

// Offers and auctions against straight sales of the same card, condition and day.
const groups = new Map<string, { card: string; prices: Partial<Record<SaleType, number[]>> }>();
for (const row of rows) {
    const key = [row.card, row.condition, row.day, row.market].join("|"), group = groups.get(key) ?? { card: row.card, prices: {} };
    group.prices[row.kind] = [...group.prices[row.kind] ?? [], row.actual];
    groups.set(key, group);
}
const mid = (values: number[], weights = values.map(() => 1)) => weightedMedian(values.map((price, index) => ({ price, weight: weights[index]! })))!;
for (const kind of ["best_offer_accepted", "auction"] as const) {
    const pairs = [...groups.values()].flatMap(({ card, prices }) => prices[kind] && prices.fixed_price ? [{ card, gap: Math.log(mid(prices[kind]) / mid(prices.fixed_price)) }] : []);
    const gaps = pairs.map(pair => pair.gap);
    console.log(`${kind} against straight sales the same day: ${pairs.length} groups, ${new Set(pairs.map(pair => pair.card)).size} cards, ` +
        `${percent(Math.exp(mid(gaps)) - 1)} plain, ${percent(Math.exp(mid(gaps, cardWeights(pairs))) - 1)} with every card equal`);
}

/** Quick sale: what sellers kept after costs, against what the average and the usual auction said, learned from other sales. */
const kept = (dollars: number) => netProceeds(marketValue(Math.max(1, Math.round(dollars * 100))), "raw").cents / 100;
function quickSale(title: string, from: Tested[], to: Tested[]) {
    const auctions = to.filter(row => row.kind === "auction"), average = fitAuctionAverage(from), typical = fitKinds(from).auction.usual;
    console.log(`\nQuick sale, ${title}: ${auctions.length} auctions, ${new Set(auctions.map(row => row.card)).size} cards, kept $${averageRange(auctions, row => kept(row.actual)).average.toFixed(2)} on average`);
    for (const [name, share] of [["average", () => average], ["typical", row => Math.exp(typical[row.era])], ["auction page", () => AUCTION_FACTOR]] as [string, (row: Tested) => number][]) {
        const miss = (row: Tested) => (kept(row.actual) - kept(row.market * share(row))) / row.market;
        const off = averageRange(auctions, miss), squared = averageRange(auctions, row => miss(row) ** 2);
        console.log(`${name.padEnd(13)} says $${averageRange(auctions, row => kept(row.market * share(row))).average.toFixed(2)}  sellers kept ${points(off.average)} more per $100 of price (95 in 100: ${points(off.low)} to ${points(off.high)})  squared miss ${squared.average.toFixed(3)}`);
    }
}

const all = fitKinds(rows);
report("Learned and scored on the same sales (reads too well)", rows, all);
// Later sales, learned only from earlier ones: the date that leaves two thirds of the sales before it.
const days = rows.map(row => row.day).sort(), cut = days[Math.floor(days.length * 2 / 3)]!;
report(`Learned before ${cut}, scored from that day on`, rows.filter(row => row.day >= cut), fitKinds(rows.filter(row => row.day < cut)));
quickSale(`learned before ${cut}, scored from that day on`, rows.filter(row => row.day < cut), rows.filter(row => row.day >= cut));
// Cards it never saw, dealt by number.
const cards = [...new Set(rows.map(row => row.card))].sort(), odd = new Set(cards.filter((_, index) => index % 2));
const [first, second] = [rows.filter(row => !odd.has(row.card)), rows.filter(row => odd.has(row.card))];
report("Learned on half the cards, scored on the other half", second, fitKinds(first));
report("The other way round", first, fitKinds(second));

const learned = { learnedThrough: days.at(-1), sales: rows.length, cards: cards.length, offers: fitOffers(rows), auctionAverage: fitAuctionAverage(rows), rules: all };
const text = JSON.stringify(learned, (_, value) => typeof value === "number" ? Math.round(value * 1e4) / 1e4 : value, 4);
console.log(`\n${text}`);
if (process.argv.includes("--save")) writeFileSync(new URL("../../shared/sale-type-rules.json", import.meta.url), `${text}\n`);
