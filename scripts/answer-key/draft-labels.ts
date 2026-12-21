// Drafts data/answer-key/labels.json from the audit evidence and the frozen snapshots.
// Labels Andrew has confirmed on the review page (source "Andrew") are never replaced.
//
//   npm run answerkey:labels -- [--premium 25]
//
// The winner rule uses each card's era premiums unless --premium sets one flat percent.
//
// A label is "sure" only when the audit names a preferred listing ID and the winner rule,
// applied over the known bands, picks that same copy. Everything else is "needs-Andrew":
// thin, conflicting or model-only evidence is flagged instead of guessed.
import fs from "node:fs/promises";
import { AUDIT_CARDS, AUDIT_EVIDENCE_FILE, argument } from "./config.ts";
import { readLabels, writeLabels, type CardLabel, type LabelCandidate, type LabelFile } from "./labels.ts";
import { listingIdFor, readSnapshot, type CardSnapshot } from "./snapshot.ts";
import { chooseWinner, CONDITION_BANDS, type ConditionBand } from "./winner-rule.ts";

interface EvidenceCard {
    prefer?: string; preferStrength?: "weak"; ties?: string[];
    candidates: { item: string; band?: ConditionBand; note: string }[];
    prohibited: { item: string; reason: string }[];
    notes: string;
}

const flat = argument("premium");
const premiumPercent = flat === undefined ? null : Number(flat);
const ruleName = premiumPercent === null ? "winner rule" : `${premiumPercent}% winner rule`;
const evidence = JSON.parse(await fs.readFile(AUDIT_EVIDENCE_FILE, "utf8")) as { cards: Record<string, EvidenceCard> };
const previous = await readLabels();
const file: LabelFile = { version: 1, premiumPercent, updatedAt: "", cards: {} };

/** The newest full photo assessment's condition, the weakest band source. */
function modelBand(snapshot: CardSnapshot, id: string): ConditionBand | null {
    const latest = [...(snapshot.listings[id]?.assessments ?? [])].filter(row => row.review.mode === "deep" && row.summary.condition)
        .sort((a, b) => a.savedAt.localeCompare(b.savedAt)).at(-1);
    const band = latest?.summary.condition as ConditionBand | undefined;
    return band && CONDITION_BANDS.includes(band) ? band : null;
}

/** First picks the local runs actually made, from recordings or saved comparison answers. */
function localWinners(snapshot: CardSnapshot) {
    return snapshot.runs.flatMap(run => {
        const recorded = run.recordedOutcome?.recommendations[0];
        if (recorded) return [{ id: recorded.listingId, total: recorded.total, searchId: run.searchId }];
        const answer = run.comparisonAnswers.at(-1)?.picks[0];
        return answer ? [{ id: answer.listingId, total: snapshot.listings[answer.listingId]?.delivered ?? null, searchId: run.searchId }] : [];
    });
}

let sure = 0, needs = 0, kept = 0;
for (const card of AUDIT_CARDS) {
    const earlier = previous?.cards[card.slug];
    if (earlier?.source === "Andrew") { file.cards[card.slug] = earlier; kept++; continue; }
    const snapshot = await readSnapshot(card);
    if (!snapshot) throw new Error(`Snapshot missing for ${card.slug}. Run npm run answerkey:snapshots first.`);
    const audit = evidence.cards[String(card.audit)] ?? { candidates: [], prohibited: [], notes: "" };
    const prohibited = audit.prohibited.map(row => ({ id: listingIdFor(row.item), reason: row.reason }));
    const vetoed = new Set(prohibited.map(row => row.id));
    const candidates = new Map<string, LabelCandidate>();
    const add = (id: string, note: string, band?: ConditionBand) => {
        const listing = snapshot.listings[id];
        const known = candidates.get(id);
        if (known) { if (note && !known.note.includes(note)) known.note = `${known.note}; ${note}`; return; }
        const fromModel = band ? null : modelBand(snapshot, id);
        // A live total the auditor checked by hand stands in when no frozen quote was saved.
        const auditTotal = /^\$(\d+(?:\.\d{1,2})?)\b/.exec(note)?.[1];
        const delivered = listing?.delivered ?? (auditTotal ? Number(auditTotal) : null);
        candidates.set(id, { id, band: band ?? fromModel, bandSource: band ? "audit" : fromModel ? "model" : null, delivered,
            note: listing?.delivered == null && auditTotal ? `${note} (audit total; no frozen quote)` : note });
    };
    for (const row of audit.candidates) add(listingIdFor(row.item), row.note, row.band);
    const winners = localWinners(snapshot);
    for (const row of winners) add(row.id, `local run first pick (${row.searchId.slice(0, 8)})`);

    let prefer: string | null = null, preferNote = "";
    if (audit.prefer?.startsWith("local-winner:")) {
        const total = Number(audit.prefer.split(":")[1]);
        const matches = [...new Set(winners.filter(row => row.total === total).map(row => row.id))];
        if (matches.length === 1) { prefer = matches[0]!; preferNote = `the audit prefers the local winner at $${total}, resolved from the run record`; add(prefer, preferNote); }
        else preferNote = `the audit prefers a $${total} local winner, but ${matches.length} recorded winners match that total`;
    } else if (audit.prefer) prefer = listingIdFor(audit.prefer);

    const rule = chooseWinner([...candidates.values()].map(row => ({ id: row.id, band: row.band, delivered: row.delivered, prohibited: vetoed.has(row.id) })), premiumPercent === null ? { era: card.era } : { premiumPercent });
    const auditTies = (audit.ties ?? []).map(listingIdFor);
    let best: string | null, confidence: CardLabel["confidence"] = "needs-Andrew", reason: string;
    if (prefer) {
        best = prefer;
        const agrees = rule.winnerId === prefer || rule.ties.includes(prefer);
        const priced = candidates.get(prefer)?.delivered != null;
        if (audit.preferStrength !== "weak" && agrees && priced && !vetoed.has(prefer)) { confidence = "sure"; reason = `Audit prefers this copy and the ${ruleName} agrees.`; }
        else reason = audit.preferStrength === "weak" ? `Audit wording is ambiguous about whether this was a preference or the app's pick.` :
            !priced ? "Audit prefers this copy, but no frozen delivered price was saved locally." :
            `Audit prefers this copy; the ${ruleName} over the known bands picks ${rule.winnerId ?? "nothing"}${rule.winnerId && candidates.get(rule.winnerId)?.bandSource === "model" ? " (model bands)" : ""}.`;
        if (preferNote) reason = `${reason} ${preferNote}.`;
    } else if (auditTies.length) {
        best = auditTies.includes(rule.winnerId ?? "") ? rule.winnerId : auditTies[0]!;
        reason = `Audit accepts ${auditTies.length} different copies; confirm which one, or keep both as ties.`;
    } else {
        best = rule.winnerId;
        reason = best ? `No audit preference by ID; the ${ruleName} picks this over ${candidates.size} candidate(s)${candidates.get(best)?.bandSource === "model" ? " using model bands" : ""}.`
            : candidates.size ? "No candidate has both a known band and a quoted delivered price." : "The audit names no listing IDs for this card.";
        if (preferNote) reason = `${reason} ${preferNote}.`;
    }
    const ties = [...new Set([...(best === rule.winnerId ? rule.ties : []), ...auditTies])].filter(id => id !== best && !vetoed.has(id));
    if (audit.notes) reason = `${reason} Notes: ${audit.notes}`;
    file.cards[card.slug] = { audit: card.audit, name: card.name, best, ties, prohibited, band: best ? candidates.get(best)?.band ?? null : null,
        confidence, reason, candidates: [...candidates.values()].sort((a, b) => (a.delivered ?? Infinity) - (b.delivered ?? Infinity)), source: "audit" };
    if (confidence === "sure") sure++; else needs++;
}
await writeLabels(file);
console.log(`Labels: ${sure} sure, ${needs} need Andrew${kept ? `, ${kept} kept from Andrew's review` : ""}. ` +
    `${Object.values(file.cards).filter(row => !row.best).length} have no best copy yet.`);
