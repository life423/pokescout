// Checks the winner rule's condition premium against market prices that are
// already cached on this computer. It makes no network requests: it reads the
// saved PKMNPrices card records (TCGplayer market price per condition) and the
// saved eBay sold listings (raw sales whose titles name a condition).
//
//   npm run answerkey:premium [-- --source <data folder>]
//
// Output: data/answer-key/reports/premium-check-<date>.{json,md}

import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../../server/lib/paths.ts";
import { AUDIT_CARDS, REPORT_DIR, argument } from "./config.ts";
import { isOtherCopy, median, medianInterval, saleTitleBand } from "./sale-titles.ts";

// Reads only: any network request is a bug, so fetch is disabled outright.
globalThis.fetch = (() => { throw new Error("premium-check makes no network requests."); }) as typeof fetch;

// The local server's data folder (POKEMON_FLIPPER_DATA_DIR), or --source <folder>.
const CACHE_DIR = path.join(path.resolve(argument("source") ?? DATA_DIR), "price-cache");

const STEPS = ["Near Mint", "Lightly Played", "Moderately Played", "Heavily Played", "Damaged"] as const;
type Step = (typeof STEPS)[number];
const SHORT: Record<Step, string> = {
  "Near Mint": "NM",
  "Lightly Played": "LP",
  "Moderately Played": "MP",
  "Heavily Played": "HP",
  Damaged: "DMG",
};

const VINTAGE_SET = /\b(base set|jungle|fossil|team rocket|gym (heroes|challenge)|neo (genesis|discovery|revelation|destiny)|legendary collection|expedition|aquapolis|skyridge|southern islands|wizards|wotc)\b/i;

interface CardPrices {
  id: number;
  name: string;
  set: string;
  vintage: boolean;
  variant: string;
  prices: Partial<Record<Step, number>>;
}

interface SoldSale {
  cardId: number;
  title: string;
  price: number;
  band: Step;
}

const round = (value: number | null, places = 2) =>
  value === null ? null : Math.round(value * 10 ** places) / 10 ** places;

function tierOf(nm: number): string {
  if (nm < 20) return "under $20";
  if (nm < 100) return "$20-$100";
  if (nm < 500) return "$100-$500";
  return "$500+";
}

const FROM_SHORT = Object.fromEntries(Object.entries(SHORT).map(([step, short]) => [short, step])) as Record<string, Step>;

async function readCache(): Promise<{ cards: Map<number, CardPrices[]>; sold: SoldSale[] }> {
  const cards = new Map<number, CardPrices[]>();
  const sold: SoldSale[] = [];
  const seenSale = new Set<number>();
  for (const file of await readdir(CACHE_DIR)) {
    let entry: { key?: unknown; data?: any };
    try {
      entry = JSON.parse(await readFile(path.join(CACHE_DIR, file), "utf8"));
    } catch {
      continue;
    }
    const key = String(entry.key ?? "");
    const detail = key.match(/^pkmnprices:\/cards\/(\d+)\?currency=usd$/);
    if (detail && entry.data && Array.isArray(entry.data.prices)) {
      const id = Number(detail[1]);
      const setName = String(entry.data.set?.name ?? "");
      const byVariant = new Map<string, CardPrices>();
      for (const price of entry.data.prices) {
        if (price.source !== "tcgplayer" || typeof price.market_price !== "number") continue;
        if (!STEPS.includes(price.condition)) continue;
        const variant = String(price.variant);
        const row = byVariant.get(variant) ?? {
          id,
          name: String(entry.data.name),
          set: setName,
          vintage: VINTAGE_SET.test(setName),
          variant,
          prices: {},
        };
        row.prices[price.condition as Step] = price.market_price;
        byVariant.set(variant, row);
      }
      cards.set(id, [...byVariant.values()]);
      continue;
    }
    const listing = key.match(/^pkmnprices:\/cards\/(\d+)\/listings\/ebay\?graded=false/);
    if (listing && Array.isArray(entry.data?.data)) {
      for (const sale of entry.data.data) {
        if (seenSale.has(sale.id) || sale.grader || typeof sale.price !== "number") continue;
        seenSale.add(sale.id);
        const title = String(sale.title ?? ""), band = saleTitleBand(title);
        if (band && !isOtherCopy(title)) sold.push({ cardId: Number(listing[1]), title, price: sale.price, band: FROM_SHORT[band]! });
      }
    }
  }
  return { cards, sold };
}

interface RatioRow {
  group: string;
  count: number;
  lpPerNm: number | null;
  mpPerLp: number | null;
  hpPerMp: number | null;
  impliedStepPremium: number | null;
}

// A step's premium is what the better band costs over the worse one:
// NM over LP = NM/LP - 1. The median of per-card premiums is reported.
function ratioRow(group: string, rows: CardPrices[]): RatioRow {
  const lp = rows.flatMap((r) => (r.prices["Near Mint"] && r.prices["Lightly Played"] ? [r.prices["Lightly Played"]! / r.prices["Near Mint"]!] : []));
  const mp = rows.flatMap((r) => (r.prices["Lightly Played"] && r.prices["Moderately Played"] ? [r.prices["Moderately Played"]! / r.prices["Lightly Played"]!] : []));
  const hp = rows.flatMap((r) => (r.prices["Moderately Played"] && r.prices["Heavily Played"] ? [r.prices["Heavily Played"]! / r.prices["Moderately Played"]!] : []));
  const steps = [...lp, ...mp, ...hp].map((ratio) => 1 / ratio - 1);
  return {
    group,
    count: rows.length,
    lpPerNm: round(median(lp)),
    mpPerLp: round(median(mp)),
    hpPerMp: round(median(hp)),
    impliedStepPremium: round(median(steps)),
  };
}

async function main() {
  const { cards, sold } = await readCache();
  // Holo or the main printing only: one row per card, the variant with an NM price,
  // preferring holofoil printings (the benchmark is holo rares).
  const rows: CardPrices[] = [];
  for (const variants of cards.values()) {
    const priced = variants.filter((v) => v.prices["Near Mint"] && v.prices["Lightly Played"]);
    const pick = priced.find((v) => /holofoil/i.test(v.variant) && !/reverse/i.test(v.variant)) ?? priced[0];
    if (pick && pick.prices["Near Mint"]! >= 2) rows.push(pick);
  }
  const groups: RatioRow[] = [ratioRow("all", rows)];
  for (const vintage of [true, false]) {
    const era = rows.filter((r) => r.vintage === vintage);
    groups.push(ratioRow(vintage ? "vintage (WotC)" : "modern", era));
    for (const tier of ["under $20", "$20-$100", "$100-$500", "$500+"]) {
      const inTier = era.filter((r) => tierOf(r.prices["Near Mint"]!) === tier);
      if (inTier.length) groups.push(ratioRow(`${vintage ? "vintage" : "modern"} ${tier}`, inTier));
    }
  }

  // eBay raw sales: per card, median price by title band, compared to the
  // next band down when both have at least three sales.
  const soldPairs: Array<{ cardId: number; name: string; vintage: boolean; benchmark: boolean; worsePrice: number; better: string; worse: string; premium: number; n: [number, number] }> = [];
  const byCard = new Map<number, SoldSale[]>();
  for (const sale of sold) byCard.set(sale.cardId, [...(byCard.get(sale.cardId) ?? []), sale]);
  for (const [cardId, sales] of byCard) {
    const record = cards.get(cardId)?.[0], name = record?.name ?? String(cardId);
    const vintage = record?.vintage ?? false, benchmark = vintage && AUDIT_CARDS.some((card) => card.name === name && record!.set.toLowerCase().includes(card.set.toLowerCase().replace("team ", "")));
    for (let i = 0; i < STEPS.length - 1; i += 1) {
      const better = sales.filter((s) => s.band === STEPS[i]).map((s) => s.price);
      const worse = sales.filter((s) => s.band === STEPS[i + 1]).map((s) => s.price);
      if (better.length >= 3 && worse.length >= 3) {
        soldPairs.push({
          cardId,
          name,
          vintage,
          benchmark,
          worsePrice: round(median(worse))!,
          better: SHORT[STEPS[i]],
          worse: SHORT[STEPS[i + 1]],
          premium: round(median(better)! / median(worse)! - 1)!,
          n: [better.length, worse.length],
        });
      }
    }
  }

  // One premium per card and step, then the median across cards with a 90% bootstrap interval.
  const summarize = (label: string, rows: typeof soldPairs) => ["NM", "LP", "MP", "HP"].map((better) => {
    const values = rows.filter((row) => row.better === better).map((row) => row.premium);
    return { group: label, step: `${better} over ${STEPS.map((step) => SHORT[step])[STEPS.findIndex((step) => SHORT[step] === better) + 1]}`, cards: values.length, median: round(median(values)), interval: medianInterval(values)?.map((value) => round(value)) ?? null };
  });
  const vintagePairs = soldPairs.filter((row) => row.vintage);
  const soldSummary = [
    ...summarize("vintage", vintagePairs),
    ...summarize("benchmark cards", soldPairs.filter((row) => row.benchmark)),
    ...summarize("vintage, worse copy under $25", vintagePairs.filter((row) => row.worsePrice < 25)),
    ...summarize("vintage, worse copy $25 or more", vintagePairs.filter((row) => row.worsePrice >= 25)),
    ...summarize("modern", soldPairs.filter((row) => !row.vintage)),
  ];

  const report = {
    generatedAt: new Date().toISOString(),
    networkRequests: 0,
    source: {
      cardRecords: cards.size,
      cardsUsed: rows.length,
      rawSalesWithTitleBand: sold.length,
    },
    tcgplayerRatios: groups,
    ebaySoldSummary: soldSummary,
    ebaySoldPairs: soldPairs,
  };

  await mkdir(REPORT_DIR, { recursive: true });
  const stamp = new Date().toISOString().slice(0, 10);
  const base = path.join(REPORT_DIR, `premium-check-${stamp}`);
  await writeFile(`${base}.json`, `${JSON.stringify(report, null, 2)}\n`);
  const lines = [
    `# Condition premium check (${stamp})`,
    "",
    `Cached card records: ${cards.size}; used ${rows.length} (NM and LP priced, NM at least $2).`,
    `Raw eBay sales with a condition in the title: ${sold.length}.`,
    "",
    "## TCGplayer market price per condition (median of per-card ratios)",
    "",
    "| Group | Cards | LP/NM | MP/LP | HP/MP | Implied premium per step |",
    "| --- | ---: | ---: | ---: | ---: | ---: |",
    ...groups.map((g) => `| ${g.group} | ${g.count} | ${g.lpPerNm ?? "-"} | ${g.mpPerLp ?? "-"} | ${g.hpPerMp ?? "-"} | ${g.impliedStepPremium === null ? "-" : `${Math.round(g.impliedStepPremium * 100)}%`} |`),
    "",
    "## eBay raw sales by step (median of per-card premiums, 90% range)",
    "",
    "Titles naming another print, language, slab or lot are left out. The condition is the seller's own claim.",
    "",
    "| Group | Step | Cards | Median premium | 90% range |",
    "| --- | --- | ---: | ---: | --- |",
    ...soldSummary.filter((row) => row.cards).map((row) => `| ${row.group} | ${row.step} | ${row.cards} | ${Math.round(row.median! * 100)}% | ${row.interval ? `${Math.round(row.interval[0]! * 100)}% to ${Math.round(row.interval[1]! * 100)}%` : "too few"} |`),
    "",
    "## eBay raw sales per card (3+ sales per band)",
    "",
    "| Card | Step | Premium | Sales |",
    "| --- | --- | ---: | --- |",
    ...soldPairs.map((p) => `| ${p.name} (${p.cardId}) | ${p.better} over ${p.worse} | ${Math.round(p.premium * 100)}% | ${p.n[0]} / ${p.n[1]} |`),
  ];
  await writeFile(`${base}.md`, `${lines.join("\n")}\n`);
  console.log(lines.join("\n"));
}

await main();
