// Folds Claude's blind photo judgments (data/answer-key/judgments/<slug>.json, written
// against the lettered copies in inspect/<slug>/packet.json) into labels.json as
// ai-provisional labels. Labels Andrew already confirmed are never overwritten:
// the judgment is attached beside them for comparison. A second round, a third read and
// tiebreaks are folded in when their files exist.
//
//   npm run answerkey:apply-judgments
import fs from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { AUDIT_CARDS, INSPECT_DIR, INSPECT_ROUND2_DIR, JUDGMENT_DIR, JUDGMENT_ROUND2_DIR, INSPECT_ROUND3_DIR, READS_ROUND3_DIR, ROUND2_SAMPLE_FILE, TIEBREAK_DIR } from "./config.ts";
import { mergeRounds } from "./merge-rounds.ts";
import { readLabels, SHORT_TO_BAND, writeLabels, type CardLabel, type CollectorJudgment, type CopyJudgment, type JudgmentConfidence, type RuleRanking, type ShortBand } from "./labels.ts";
import { settle, type Tiebreak } from "./settle.ts";
import { chooseWinner, rankCopies, type Era, type RuleCandidate } from "./winner-rule.ts";

interface PacketCopy { letter: string; listingId: string; delivered: number | null; photoCount: number }
interface RawCopy {
    letter: string; exactCard: CopyJudgment["exactCard"]; band: ShortBand | null; bandConfidence: JudgmentConfidence; defects: string[];
    coverage: CopyJudgment["coverage"]; sellerClaim: ShortBand | null; vsSeller: CopyJudgment["vsSeller"]; neverRecommend: boolean; neverReason?: string; note: string;
}
interface RawJudgment {
    slug: string; copies: RawCopy[]; best: string | null; top5: string[]; acceptable: string[];
    premiumJustified: CollectorJudgment["premiumJustified"]; confidence: JudgmentConfidence; reason: string;
}

const BANDS = new Set(Object.keys(SHORT_TO_BAND));
const CONFIDENCE = new Set(["high", "medium", "low"]);

/** Checks a judgment file against its packet and turns letters into listing IDs. Throws on anything malformed. */
export function toCollectorJudgment(raw: RawJudgment, packet: { copies: PacketCopy[] }, inspectedAt: string): CollectorJudgment {
    const byLetter = new Map(packet.copies.map(copy => [copy.letter, copy]));
    const id = (letter: string) => {
        const copy = byLetter.get(letter);
        if (!copy) throw new Error(`${raw.slug}: unknown copy letter ${letter}`);
        return copy.listingId;
    };
    const seen = new Set<string>();
    const copies: CopyJudgment[] = raw.copies.map(row => {
        const copy = byLetter.get(row.letter);
        if (!copy) throw new Error(`${raw.slug}: unknown copy letter ${row.letter}`);
        if (seen.has(row.letter)) throw new Error(`${raw.slug}: copy ${row.letter} judged twice`);
        seen.add(row.letter);
        if (row.band !== null && !BANDS.has(row.band)) throw new Error(`${raw.slug}: copy ${row.letter} has unknown band ${row.band}`);
        if (!CONFIDENCE.has(row.bandConfidence)) throw new Error(`${raw.slug}: copy ${row.letter} has unknown confidence`);
        return {
            id: copy.listingId, letter: row.letter, exactCard: row.exactCard, band: row.band, bandConfidence: row.bandConfidence, defects: row.defects ?? [],
            coverage: row.coverage, photos: copy.photoCount, sellerClaim: row.sellerClaim && BANDS.has(row.sellerClaim) ? row.sellerClaim : null,
            vsSeller: row.vsSeller, delivered: copy.delivered, neverRecommend: !!row.neverRecommend,
            note: [row.note, row.neverRecommend && row.neverReason ? `Never recommend: ${row.neverReason}` : ""].filter(Boolean).join(" "),
        };
    });
    const missing = packet.copies.filter(copy => !seen.has(copy.letter)).map(copy => copy.letter);
    if (missing.length) throw new Error(`${raw.slug}: copies not judged: ${missing.join(", ")}`);
    if (!CONFIDENCE.has(raw.confidence)) throw new Error(`${raw.slug}: unknown card confidence`);
    const never = new Set(raw.copies.filter(row => row.neverRecommend).map(row => row.letter));
    for (const letter of [raw.best, ...raw.top5, ...raw.acceptable].filter((value): value is string => !!value))
        if (never.has(letter)) throw new Error(`${raw.slug}: copy ${letter} is both recommended and never-recommend`);
    if (raw.best && raw.top5[0] !== raw.best) throw new Error(`${raw.slug}: top5 must start with the best copy`);
    if (raw.top5.length > 5) throw new Error(`${raw.slug}: top5 has more than five copies`);
    return {
        source: "ai-provisional", inspectedAt,
        best: raw.best ? id(raw.best) : null,
        top5: raw.top5.map(id),
        acceptable: [...new Set(raw.acceptable.map(id))],
        overgraded: raw.copies.filter(row => row.vsSeller === "overgraded").map(row => id(row.letter)),
        undergraded: raw.copies.filter(row => row.vsSeller === "undergraded").map(row => id(row.letter)),
        neverRecommend: raw.copies.filter(row => row.neverRecommend).map(row => ({ id: id(row.letter), reason: row.neverReason ?? row.note })),
        premiumJustified: raw.premiumJustified, confidence: raw.confidence, reason: raw.reason, copies,
    };
}

/** Reads one judgment file against its packet. Null when there is none. */
export async function loadJudgment(judgments: string, packets: string, slug: string): Promise<CollectorJudgment | null> {
    const file = path.join(judgments, `${slug}.json`);
    try {
        const raw = JSON.parse(await fs.readFile(file, "utf8")) as RawJudgment;
        const packet = JSON.parse(await fs.readFile(path.join(packets, slug, "packet.json"), "utf8")) as { copies: PacketCopy[] };
        return toCollectorJudgment({ ...raw, slug }, packet, (await fs.stat(file)).mtime.toISOString());
    } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

interface RawTiebreak { winner: string | null; copies: { letter: string; band: ShortBand | null; neverRecommend: boolean; observation: string }[]; observation: string }
/** Checks a tiebreak against its packet and turns letters into listing IDs. Throws on anything malformed. */
export function toTiebreak(raw: RawTiebreak, packet: { copies: { letter: string; listingId: string }[] }): Tiebreak {
    const ids = new Map(packet.copies.map(copy => [copy.letter, copy.listingId]));
    const copies = raw.copies.map(row => {
        if (!ids.has(row.letter)) throw new Error(`tiebreak: unknown copy letter ${row.letter}`);
        if (row.band !== null && !BANDS.has(row.band)) throw new Error(`tiebreak: unknown band ${row.band}`);
        return { id: ids.get(row.letter)!, band: row.band, neverRecommend: !!row.neverRecommend, observation: row.observation };
    });
    if (copies.length !== ids.size || new Set(copies.map(copy => copy.id)).size !== ids.size) throw new Error("tiebreak: every disputed copy must be judged once");
    if (raw.winner !== null && !ids.has(raw.winner)) throw new Error(`tiebreak: unknown winner ${raw.winner}`);
    const winner = raw.winner ? ids.get(raw.winner)! : null;
    if (copies.some(copy => copy.id === winner && copy.neverRecommend)) throw new Error("tiebreak: the winner is never-recommend");
    if (!raw.observation?.trim()) throw new Error("tiebreak: no deciding observation");
    return { winner, copies, observation: raw.observation };
}

/** The winner rule over the copies the judgment put in its top five or called acceptable. */
export function rankByRule(judgment: CollectorJudgment, era: Era): RuleRanking {
    const accepted = new Set([...judgment.top5, ...judgment.acceptable]);
    const copies: RuleCandidate[] = judgment.copies.filter(copy => copy.exactCard === "yes" && accepted.has(copy.id))
        .map(copy => ({ id: copy.id, band: copy.band ? SHORT_TO_BAND[copy.band] : null, delivered: copy.delivered, prohibited: copy.neverRecommend }));
    const top5 = rankCopies(copies, { era }), winner = top5[0] ?? null;
    return { era, winner, top5, flat25Winner: chooseWinner(copies, { premiumPercent: 25 }).winnerId,
        firstRoundGradeOnly: !!judgment.copies.find(copy => copy.id === winner)?.firstRoundOnly };
}

/** The label an ai-provisional judgment implies. Andrew's labels keep their own picks. */
export function applyJudgment(label: CardLabel, judgment: CollectorJudgment): CardLabel {
    if (label.source === "Andrew") return { ...label, collector: judgment };
    const bestCopy = judgment.copies.find(copy => copy.id === judgment.best);
    const prohibited = new Map(label.prohibited.map(row => [row.id, row]));
    for (const row of judgment.neverRecommend) if (!prohibited.has(row.id)) prohibited.set(row.id, { id: row.id, reason: `photo inspection: ${row.reason}` });
    const candidates = new Map(label.candidates.map(row => [row.id, row]));
    for (const copy of judgment.copies) {
        const existing = candidates.get(copy.id);
        candidates.set(copy.id, {
            id: copy.id, band: copy.band ? SHORT_TO_BAND[copy.band] : existing?.band ?? null,
            bandSource: copy.band ? "photo" : existing?.bandSource ?? null,
            delivered: copy.delivered ?? existing?.delivered ?? null,
            note: [existing?.note?.split(/(?:^| \| )photo: /)[0], `photo: ${copy.band ?? "unknown"} (${copy.bandConfidence})${copy.defects.length ? `; ${copy.defects.join(", ")}` : ""}`].filter(Boolean).join(" | "),
        });
    }
    return {
        ...label,
        auditBest: label.source === "audit" ? label.best : label.auditBest ?? null,
        best: judgment.best,
        ties: judgment.acceptable.filter(id => id !== judgment.best),
        prohibited: [...prohibited.values()],
        band: bestCopy?.band ? SHORT_TO_BAND[bestCopy.band] : null,
        confidence: "needs-Andrew",
        reason: `Photo inspection (ai-provisional, ${judgment.confidence} confidence): ${judgment.reason}`,
        candidates: [...candidates.values()].sort((a, b) => (a.delivered ?? Infinity) - (b.delivered ?? Infinity)),
        source: "ai-provisional",
        collector: judgment,
    };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const labels = await readLabels();
    if (!labels) throw new Error("No labels.json yet. Run npm run answerkey:labels first.");
    const sample = await fs.readFile(ROUND2_SAMPLE_FILE, "utf8").then(text => JSON.parse(text) as Record<string, { open: number }>).catch(() => null);
    const readTiebreak = async (slug: string) => {
        const text = await fs.readFile(path.join(TIEBREAK_DIR, `${slug}.json`), "utf8").catch(() => null);
        return text === null ? null : toTiebreak(JSON.parse(text) as RawTiebreak, JSON.parse(await fs.readFile(path.join(TIEBREAK_DIR, `${slug}.packet.json`), "utf8")));
    };
    const readChecks = async (slug: string) => JSON.parse(await fs.readFile(path.join(TIEBREAK_DIR, `${slug}.checks.json`), "utf8").catch(() => "[]")) as Tiebreak["copies"];
    const settled: Record<string, number> = {};
    const outcomes: Record<string, number> = {};
    let applied = 0;
    const problems: string[] = [], moved: string[] = [];
    for (const card of AUDIT_CARDS) {
        try {
            let judgment = await loadJudgment(JUDGMENT_DIR, INSPECT_DIR, card.slug);
            if (!judgment) { problems.push(`${card.slug}: no judgment`); continue; }
            const second = await loadJudgment(JUDGMENT_ROUND2_DIR, INSPECT_ROUND2_DIR, card.slug);
            if (second) {
                const merged = mergeRounds(judgment, second, sample?.[card.slug]?.open ?? 0);
                judgment = { ...merged.judgment, rounds: merged.rounds };
                outcomes[merged.rounds.outcome] = (outcomes[merged.rounds.outcome] ?? 0) + 1;
            }
            const third = await loadJudgment(READS_ROUND3_DIR, INSPECT_ROUND3_DIR, card.slug);
            if (third) {
                const before = judgment.confidence;
                judgment = settle(judgment, third, await readTiebreak(card.slug), await readChecks(card.slug));
                const kind = `${judgment.settled!.winnerChanged ? "winner changed" : "winner kept"}, ${before} to ${judgment.confidence}`;
                settled[kind] = (settled[kind] ?? 0) + 1;
            }
            const rule = rankByRule(judgment, card.era);
            labels.cards[card.slug] = { ...applyJudgment(labels.cards[card.slug]!, judgment), rule };
            if (rule.winner !== rule.flat25Winner) moved.push(card.slug);
            applied++;
        } catch (error) { problems.push(`${card.slug}: ${error instanceof Error ? error.message : String(error)}`); }
    }
    if (Object.keys(outcomes).length) console.log("Second round:", outcomes);
    if (Object.keys(settled).length) console.log("Third read:", settled);
    console.log(`Rule winners the era premiums move from the flat 25% rule: ${moved.join(", ") || "none"}`);
    await writeLabels({ ...labels, premiumPercent: null });
    console.log(`Applied ${applied} judgment(s).${problems.length ? `\n${problems.join("\n")}` : ""}`);
}
