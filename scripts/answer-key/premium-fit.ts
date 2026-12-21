// Which condition premium reproduces the collector's own choices? Runs the winner
// rule over each card's photo-judged copies under several settings and counts how
// often the rule's winner is the collector's best (or one of their acceptable copies).
// Offline: reads labels.json only.
//
//   npm run answerkey:premium-fit
import "./offline-guard.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { AUDIT_CARDS, REPORT_DIR } from "./config.ts";
import { readLabels, SHORT_TO_BAND } from "./labels.ts";
import { chooseWinner, PREMIUM_PRESETS, type RuleCandidate, type WinnerRuleOptions } from "./winner-rule.ts";

const SETTINGS: Record<string, WinnerRuleOptions> = {
    "flat 0% (cheapest wins)": { premiumPercent: 0 },
    "flat 15%": { premiumPercent: 15 },
    "flat 25% (original)": { premiumPercent: 25 },
    "flat 40%": { premiumPercent: 40 },
    "flat 60%": { premiumPercent: 60 },
    "vintage table (NM 65 / LP 30 / MP 30)": { stepPremiums: PREMIUM_PRESETS.vintage },
    "flat 100%": { premiumPercent: 100 },
};

const labels = await readLabels();
if (!labels) throw new Error("No labels.json yet.");
const rows: { slug: string; confidence: string; best: string | null; acceptable: string[]; winners: Record<string, string | null> }[] = [];
for (const card of AUDIT_CARDS) {
    const judgment = labels.cards[card.slug]?.collector;
    if (!judgment) continue;
    const candidates: RuleCandidate[] = judgment.copies.filter(copy => copy.exactCard === "yes").map(copy => ({
        id: copy.id, band: copy.band ? SHORT_TO_BAND[copy.band] : null, delivered: copy.delivered, prohibited: copy.neverRecommend,
    }));
    const winners = Object.fromEntries(Object.entries(SETTINGS).map(([name, options]) => [name, chooseWinner(candidates, options).winnerId]));
    rows.push({ slug: card.slug, confidence: judgment.confidence, best: judgment.best, acceptable: judgment.acceptable, winners });
}

const summary = Object.keys(SETTINGS).map(name => {
    const withBest = rows.filter(row => row.best);
    const confident = withBest.filter(row => row.confidence !== "low");
    return {
        setting: name,
        cards: withBest.length,
        exact: withBest.filter(row => row.winners[name] === row.best).length,
        acceptable: withBest.filter(row => row.winners[name] && row.acceptable.includes(row.winners[name]!)).length,
        exactHighMedium: confident.filter(row => row.winners[name] === row.best).length,
        highMedium: confident.length,
    };
});
await fs.mkdir(REPORT_DIR, { recursive: true });
const date = new Date().toISOString().slice(0, 10);
const base = path.join(REPORT_DIR, `premium-fit-${date}`);
await fs.writeFile(`${base}.json`, JSON.stringify({ date, summary, cards: rows }, null, 2) + "\n");
const lines = [`# Premium fit against the collector's photo judgments (${date})`, "",
    "The winner rule runs over each card's photo-judged exact copies (unknown band, unquoted shipping and never-recommend copies excluded, as always).", "",
    "This shows which setting imitates the photo judge, not what the market pays: the judge set its own premiums. Use the premium check for market evidence.", "",
    "| Setting | Rule winner = collector best | Rule winner acceptable | Exact, high/medium confidence cards |", "| --- | ---: | ---: | ---: |",
    ...summary.map(row => `| ${row.setting} | ${row.exact}/${row.cards} | ${row.acceptable}/${row.cards} | ${row.exactHighMedium}/${row.highMedium} |`), ""];
await fs.writeFile(`${base}.md`, lines.join("\n"));
console.log(lines.join("\n"));
