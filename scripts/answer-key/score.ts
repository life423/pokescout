// Scores the CURRENT pipeline against the answer key. $0 and offline: saved assessments
// are replayed through today's final comparison with every provider stubbed, and any
// attempted eBay, OpenAI or other network request fails the run.
//
//   npm run answerkey:score -- --version <label> [--sure-only]
//
// Writes data/answer-key/reports/<label>-<date>.json and .md.
import { blockedRequests, removeOfflineData } from "./offline-guard.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { AUDIT_CARDS, REPORT_DIR, argument } from "./config.ts";
import { photoCheckReason, STALE_STAMP_REASON, unsupportedReason } from "./diagnose.ts";
import { readLabels, tieHit, type CardLabel } from "./labels.ts";
import { replay, type ReplayResult } from "./replay.ts";
import { readSnapshot, type CardSnapshot } from "./snapshot.ts";
import { PREMIUM_PRESETS } from "./winner-rule.ts";

type MissKind = "not discovered" | "not reviewed" | "timed out" | "rejected" | "outranked" | "no pick";
interface CardScore {
    slug: string; audit: number; name: string; confidence: CardLabel["confidence"]; best: string; ties: string[];
    /** Who made the label, and the photo judgment's own confidence when there is one. */
    source: CardLabel["source"]; judgment: "high" | "medium" | "low" | null;
    /** The pipeline winner is in the collector's top five / was inspected at all, and the band the collector saw on it. */
    top5: boolean; winnerInspected: boolean | null; winnerBand: string | null;
    /** The pipeline winner is the winner rule's own pick / in its top five. Grade and price only, so a second opinion, not the label. */
    ruleWinner: string | null; ruleExact: boolean; ruleTop5: boolean;
    /** The newest local run's recorded first pick, and how the collector judged it. */
    savedPick: string | null; savedPickVerdict: string | null;
    scoreable: boolean; winner: string | null; picks: string[]; selection: ReplayResult["selection"];
    exact: boolean; tie: boolean; prohibitedWinner: boolean; prohibitedPick: string | null;
    miss: null | { kind: MissKind; detail: string };
    /** Why each replayed copy that did not reach the comparison was left out. */
    exclusions: Record<string, number>;
    poolSize: number;
    runs: { searchId: string; savedAt: string; winner: string | null; exact: boolean; tie: boolean; selection: ReplayResult["selection"]; recordedWinner: string | null }[];
    error: string | null;
}

const version = argument("version");
if (!version || !/^[\w.-]{1,60}$/.test(version)) {
    console.error("Usage: npm run answerkey:score -- --version <label>   (letters, digits, dot, dash or underscore)");
    process.exit(2);
}
const sureOnly = process.argv.includes("--sure-only");
const labels = await readLabels();
if (!labels) { console.error("No labels.json yet. Run npm run answerkey:labels first."); process.exit(2); }

function explainMiss(snapshot: CardSnapshot, label: CardLabel, result: ReplayResult, winner: string | null): CardScore["miss"] {
    const id = label.best!, listing = snapshot.listings[id];
    if (!listing) return { kind: "not discovered", detail: "No local run's inventory contains this listing." };
    const runs = snapshot.runs.filter(run => run.kind === "assessed");
    const full = listing.assessments.filter(row => row.review.mode === "deep" && row.review.reviewStage === "condition" && row.review.conditionAssessment);
    if (!full.length) {
        if (!runs.length) return { kind: "not reviewed", detail: "No local run of this card has saved photo assessments (hosted runs only)." };
        const latest = [...listing.assessments].sort((a, b) => a.savedAt.localeCompare(b.savedAt)).at(-1);
        if (latest) {
            const reason = unsupportedReason(latest.review, parseCardSearch(snapshot.resolvedPrinting));
            if (latest.review.identityTriage === "rejected" || latest.review.verdict === "conflicting-evidence" || latest.review.preflightExcluded)
                return { kind: "rejected", detail: `identity stage: ${reason ?? latest.review.verdict ?? "rejected"}` };
            return { kind: "timed out", detail: `identity read saved but no condition assessment (${latest.summary.reviewStage ?? "stage unknown"})` };
        }
        if (runs.some(run => run.conditionAdmittedIds.includes(id) || run.identityAdmittedIds.includes(id))) return { kind: "timed out", detail: "admitted for review but no assessment was saved" };
        if (runs.some(run => run.identityCandidateIds.includes(id))) return { kind: "not reviewed", detail: "in the analysis queue but never admitted before the review window closed" };
        return { kind: "not reviewed", detail: "discovered but outside every run's analysis plan" };
    }
    const entry = result.pool.find(row => row.listingId === id);
    if (!entry) return { kind: "rejected", detail: "assessed, but its run kept no frozen eBay details" };
    const evaluated = result.evaluation?.evaluatedListingIds ?? [];
    if (!evaluated.includes(id)) {
        const criteria = parseCardSearch(snapshot.resolvedPrinting);
        const now = Date.parse(entry.details.retrievedAt ?? "") || Date.now();
        const reason = unsupportedReason(entry.review, criteria) ?? photoCheckReason(entry.details, entry.review, criteria, now);
        if (reason) return { kind: "rejected", detail: reason };
        const final = photoCheckReason(entry.finalDetails, entry.review, criteria, Date.parse(entry.finalDetails.retrievedAt ?? "") || now);
        if (final) return { kind: "rejected", detail: `final check: ${final}` };
        return { kind: "rejected", detail: "quote not current (price, shipping, photos or availability changed)" };
    }
    if (!winner) return { kind: "no pick", detail: "the comparison returned no recommendation" };
    const picks = result.evaluation!.recommendations.map(pick => pick.listingId);
    const rank = picks.indexOf(id);
    return { kind: "outranked", detail: `by ${winner}${rank >= 0 ? ` (label copy ranked ${rank + 1} of ${picks.length})` : " (label copy not in the five picks)"}` };
}

const scores: CardScore[] = [];
for (const card of AUDIT_CARDS) {
    const label = labels.cards[card.slug];
    if (!label?.best || (sureOnly && label.confidence !== "sure")) continue;
    const snapshot = await readSnapshot(card);
    if (!snapshot) throw new Error(`Snapshot missing for ${card.slug}. Run npm run answerkey:snapshots first.`);
    const assessedRuns = snapshot.runs.filter(run => run.kind === "assessed");
    const result = await replay(snapshot, assessedRuns);
    const picks = result.evaluation?.recommendations.map(pick => pick.listingId) ?? [];
    const winner = picks[0] ?? null;
    const runScores: CardScore["runs"] = [];
    for (const run of assessedRuns) {
        const single = await replay(snapshot, [run]);
        const runWinner = single.evaluation?.recommendations[0]?.listingId ?? null;
        runScores.push({ searchId: run.searchId, savedAt: run.savedAt, winner: runWinner, exact: runWinner === label.best, tie: tieHit(label, runWinner),
            selection: single.selection, recordedWinner: run.recordedOutcome?.recommendations[0]?.listingId ?? run.comparisonAnswers.at(-1)?.picks[0]?.listingId ?? null });
    }
    const exact = winner === label.best, tie = tieHit(label, winner);
    const criteria = parseCardSearch(snapshot.resolvedPrinting), evaluated = new Set(result.evaluation?.evaluatedListingIds ?? []);
    const exclusions: Record<string, number> = {};
    for (const entry of result.pool.filter(row => !evaluated.has(row.listingId))) {
        const reason = unsupportedReason(entry.review, criteria) ?? photoCheckReason(entry.details, entry.review, criteria, Date.parse(entry.details.retrievedAt ?? "") || Date.now())
            ?? "quote not current";
        const rule = reason.replace(/^listing check: .*/, "listing check").replace(/^(identity verdict|printing|review|assessment outcome|unresolved) .*/, "$1");
        exclusions[rule] = (exclusions[rule] ?? 0) + 1;
    }
    const judged = (id: string | null) => id ? label.collector?.copies.find(copy => copy.id === id) ?? null : null;
    const verdict = (id: string | null) => {
        if (!id || !label.collector) return null;
        if (id === label.best) return "best";
        if (label.collector.top5.includes(id)) return `top5 #${label.collector.top5.indexOf(id) + 1}`;
        if (label.ties.includes(id)) return "acceptable";
        const copy = judged(id);
        if (!copy) return "not inspected";
        return copy.neverRecommend ? `never recommend (${copy.band ?? "?"})` : `not acceptable (${copy.band ?? "?"})`;
    };
    const savedPick = [...runScores].sort((a, b) => a.savedAt.localeCompare(b.savedAt)).at(-1)?.recordedWinner ?? null;
    scores.push({ slug: card.slug, audit: card.audit, name: card.name, confidence: label.confidence, best: label.best, ties: label.ties,
        source: label.source, judgment: label.collector?.confidence ?? null,
        top5: !!winner && !!label.collector?.top5.includes(winner), winnerInspected: label.collector ? !!judged(winner) : null,
        ruleWinner: label.rule?.winner ?? null, ruleExact: !!winner && winner === label.rule?.winner, ruleTop5: !!winner && !!label.rule?.top5.includes(winner),
        winnerBand: judged(winner)?.band ?? null, savedPick, savedPickVerdict: verdict(savedPick),
        scoreable: assessedRuns.length > 0, winner, picks, exclusions, poolSize: result.pool.length, selection: result.selection, exact, tie,
        prohibitedWinner: !!winner && label.prohibited.some(row => row.id === winner),
        prohibitedPick: picks.find(id => label.prohibited.some(row => row.id === id)) ?? null,
        miss: tie ? null : explainMiss(snapshot, label, result, winner), runs: runScores, error: result.error });
    console.log(`${card.slug}: ${tie ? (exact ? "HIT" : "TIE") : "MISS"} winner=${winner ?? "none"} label=${label.best}${tie ? "" : ` (${scores.at(-1)!.miss!.kind}: ${scores.at(-1)!.miss!.detail})`}`);
}
if (blockedRequests.length) {
    console.error(`FAILED: the scorer attempted ${blockedRequests.length} network request(s): ${[...new Set(blockedRequests)].join(", ")}. No report was written.`);
    removeOfflineData();
    process.exit(1);
}

const pct = (part: number, whole: number) => whole ? Math.round(part / whole * 1000) / 10 : 0;
const summarize = (rows: CardScore[]) => ({
    labeled: rows.length, exact: rows.filter(row => row.exact).length, tie: rows.filter(row => row.tie).length,
    exactPercent: pct(rows.filter(row => row.exact).length, rows.length), tiePercent: pct(rows.filter(row => row.tie).length, rows.length),
    top5: rows.filter(row => row.top5).length,
    ruleExact: rows.filter(row => row.ruleExact).length, ruleTop5: rows.filter(row => row.ruleTop5).length,
    /** The pipeline picked a copy no inspector has looked at: unknown, neither right nor wrong. */
    unjudgedWinner: rows.filter(row => row.winner && row.winnerInspected === false).length,
    prohibitedWinner: rows.filter(row => row.prohibitedWinner).length,
    prohibitedPicks: rows.filter(row => row.prohibitedPick).length,
    misses: Object.fromEntries((["not discovered", "not reviewed", "timed out", "rejected", "outranked", "no pick"] as MissKind[])
        .map(kind => [kind, rows.filter(row => row.miss?.kind === kind).length])),
});
const scoreable = scores.filter(row => row.scoreable);
let commit = "unknown";
try { commit = execFileSync("git", ["rev-parse", "--short", "HEAD"], { encoding: "utf8" }).trim(); } catch { /* not a checkout */ }
const date = new Date().toISOString().slice(0, 10);
const report = { version, date, commit, premiumPercent: labels.premiumPercent, sureOnly, networkRequests: 0,
    method: "Union of each card's newest saved full assessment per listing across local runs, replayed through today's createDealEvaluator with providers stubbed. " +
        "The offer comparison reuses a saved answer only when today's request matches it byte for byte; otherwise it uses the pipeline's own replay fallback (highest grade, then lowest delivered total) and the usual ordering code.",
    all: summarize(scores), scoreable: summarize(scoreable), sure: summarize(scores.filter(row => row.confidence === "sure")),
    sureScoreable: summarize(scoreable.filter(row => row.confidence === "sure")),
    aiHighMedium: summarize(scores.filter(row => row.source === "ai-provisional" && row.judgment !== "low")),
    aiHighMediumScoreable: summarize(scoreable.filter(row => row.source === "ai-provisional" && row.judgment !== "low")),
    staleEvidenceCards: scores.filter(row => row.poolSize && (row.exclusions[STALE_STAMP_REASON] ?? 0) === row.poolSize).map(row => row.slug),
    exclusions: scores.reduce((all, row) => { for (const [rule, count] of Object.entries(row.exclusions)) all[rule] = (all[rule] ?? 0) + count; return all; }, {} as Record<string, number>),
    perRun: { runs: scores.flatMap(row => row.runs).length, exact: scores.flatMap(row => row.runs).filter(run => run.exact).length, tie: scores.flatMap(row => row.runs).filter(run => run.tie).length },
    cards: scores };
await fs.mkdir(REPORT_DIR, { recursive: true });
const base = path.join(REPORT_DIR, `${version}-${date}`);
await fs.writeFile(`${base}.json`, JSON.stringify(report, null, 2) + "\n");
const line = (name: string, s: ReturnType<typeof summarize>) =>
    `| ${name} | ${s.labeled} | ${s.exact} (${s.exactPercent}%) | ${s.tie} (${s.tiePercent}%) | ${s.top5} | ${s.ruleExact} | ${s.ruleTop5} | ${s.unjudgedWinner} | ${s.prohibitedWinner} | ${s.prohibitedPicks} | ${Object.entries(s.misses).filter(([, n]) => n).map(([k, n]) => `${k} ${n}`).join(", ") || "none"} |`;
const premiums = labels.premiumPercent === null
    ? `Winner rule premiums by era: ${[...new Set(AUDIT_CARDS.map(card => card.era))].map(era => `${era} NM ${PREMIUM_PRESETS[era]["near-mint"]}% / LP ${PREMIUM_PRESETS[era]["lightly-played"]}% / MP ${PREMIUM_PRESETS[era]["moderately-played"]}%`).join("; ")}.`
    : `Winner rule premium ${labels.premiumPercent}% per condition step.`;
const markdown = [`# Answer key score: ${version} (${date}, ${commit})`, "",
    `${premiums} Offline, $0, ${report.networkRequests} network requests.`, "", report.method, "",
    "| Set | Labeled | Exact ID | Exact or acceptable | First pick in top 5 | First pick is the rule's | First pick in the rule's top 5 | First pick never inspected | First pick prohibited | Prohibited anywhere in five | Misses |", "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | --- |",
    line("All labeled cards", report.all), line("Cards with saved assessments", report.scoreable), line("Sure labels (human-confirmed or audit-agreed)", report.sure), line("Sure, with saved assessments", report.sureScoreable),
    line("AI photo labels, high/medium confidence", report.aiHighMedium), line("AI photo labels high/medium, with saved assessments", report.aiHighMediumScoreable), "",
    "Exact or acceptable is lenient: always taking the cheapest inspected copy also scores high on it. Judge ranking changes by exact ID and first pick in top 5.", "",
    "The rule columns compare with the winner rule over the same photo-judged copies. It sees only grade and price, so it cannot tell a clean copy from a scratched one in the same grade.", "",
    "Label sources: " + Object.entries(scores.reduce((all, row) => { all[row.source] = (all[row.source] ?? 0) + 1; return all; }, {} as Record<string, number>)).map(([k, n]) => `${k} ${n}`).join(", ") +
        ". ai-provisional labels come from Claude's blind inspection of the seller photos; only Andrew's confirmations are ground truth.", "",
    `Per local run (recorded answers where today's request matches): ${report.perRun.exact}/${report.perRun.runs} exact, ${report.perRun.tie}/${report.perRun.runs} exact or tie.`, "",
    `Labels marked needs-Andrew that the drafter derived from model bands can agree with the pipeline for the wrong reason. Trust the sure rows until Andrew reviews the rest.`, "",
    `Cards whose every saved assessment predates the stamp check (today's pipeline rejects them all; a fresh local run is needed to score them): ${report.staleEvidenceCards.length ? report.staleEvidenceCards.join(", ") : "none"}.`, "",
    "Why replayed copies were left out of the comparison (all scored cards):", "",
    ...Object.entries(report.exclusions).sort((a, b) => b[1] - a[1]).map(([rule, count]) => `- ${rule}: ${count}`), "",
    "| # | Card | Label | Source | Photo confidence | Pipeline winner (band seen) | Comparison | Result | Newest saved pick |", "| ---: | --- | --- | --- | --- | --- | --- | --- | --- |",
    ...scores.map(row => `| ${row.audit} | ${row.name} | ${row.best.split("|")[1]} | ${row.source} | ${row.judgment ?? "-"} | ${row.winner?.split("|")[1] ?? "none"}${row.winnerBand ? ` (${row.winnerBand})` : row.winner && row.winnerInspected === false ? " (not inspected)" : ""} | ${row.selection} | ${row.tie ? (row.exact ? "hit" : "acceptable") : `${row.miss!.kind}: ${row.miss!.detail.replace(/\|/g, "/")}`}${row.top5 && !row.tie ? " · in top 5" : ""}${row.prohibitedPick ? row.prohibitedWinner ? " · FIRST PICK PROHIBITED" : " · prohibited copy lower in the five" : ""} | ${row.savedPick ? `${row.savedPick.split("|")[1]} (${row.savedPickVerdict ?? "-"})` : "-"} |`),
    ""].join("\n");
await fs.writeFile(`${base}.md`, markdown);
removeOfflineData();
console.log(`\nExact ${report.all.exact}/${report.all.labeled} (${report.all.exactPercent}%), exact or tie ${report.all.tie}/${report.all.labeled} (${report.all.tiePercent}%). ` +
    `With saved assessments: exact ${report.scoreable.exact}/${report.scoreable.labeled}, tie ${report.scoreable.tie}/${report.scoreable.labeled}.\nReport: ${base}.md`);
