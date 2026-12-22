// The human answer key: data/answer-key/labels.json. One entry per audit card.
import fs from "node:fs/promises";
import { writeJsonAtomic } from "../../server/lib/atomic-json.ts";
import { LABELS_FILE } from "./config.ts";
import type { RoundComparison } from "./merge-rounds.ts";
import type { Settlement } from "./settle.ts";
import type { ConditionBand, Era } from "./winner-rule.ts";

export type LabelConfidence = "sure" | "needs-Andrew";

export interface LabelCandidate {
    id: string;
    band: ConditionBand | null;
    /** Who supplied the band: the audit notes, Andrew, Claude's photo inspection, or the saved model reading (weakest). */
    bandSource: "audit" | "Andrew" | "photo" | "model" | null;
    delivered: number | null;
    note: string;
}

export type JudgmentConfidence = "high" | "medium" | "low";
export type ShortBand = "NM" | "LP" | "MP" | "HP" | "DMG";
export const SHORT_TO_BAND: Record<ShortBand, ConditionBand> = {
    NM: "near-mint", LP: "lightly-played", MP: "moderately-played", HP: "heavily-played", DMG: "damaged",
};

/** One inspected copy, judged from the seller's photos only. */
export interface CopyJudgment {
    id: string;
    /** The copy's letter in the packet the card's reason was written from, so the reason can be read beside the photos. */
    letter?: string;
    /** Is this the wanted card: right name, number, set, English, Unlimited, holo? */
    exactCard: "yes" | "no" | "unsure";
    band: ShortBand | null;
    bandConfidence: JudgmentConfidence;
    defects: string[];
    /** What the photos show: front, back, corners, edges, holo surface, close-ups. */
    coverage: { front: boolean; back: boolean; corners: boolean; edges: boolean; holo: boolean; closeups: boolean };
    photos: number;
    /** The seller's own claim (title or item specifics), when stated. */
    sellerClaim: ShortBand | null;
    vsSeller: "overgraded" | "undergraded" | "accurate" | "unstated";
    delivered: number | null;
    neverRecommend: boolean;
    note: string;
    /** Only the first photo round graded this copy. */
    firstRoundOnly?: boolean;
}

/**
 * A collector's per-card judgment. "ai-provisional" means Claude judged the photos;
 * "human-confirmed" means Andrew confirmed it on the review page. Only the second is ground truth.
 */
export interface CollectorJudgment {
    source: "ai-provisional" | "human-confirmed";
    inspectedAt: string;
    best: string | null;
    top5: string[];
    acceptable: string[];
    overgraded: string[];
    undergraded: string[];
    neverRecommend: { id: string; reason: string }[];
    premiumJustified: { answer: "yes" | "no" | "not applicable"; why: string };
    confidence: JudgmentConfidence;
    reason: string;
    copies: CopyJudgment[];
    /** How a second blind round compared, when one was run. */
    rounds?: RoundComparison;
    /** How a third blind read and any tiebreak settled a card the rounds left open. */
    settled?: Settlement;
}

/**
 * What the winner rule makes of the copies the photo judgment found acceptable, by grade and
 * price alone. Kept beside the photo pick, never in place of it: the rule cannot see how clean
 * a copy is within its grade.
 */
export interface RuleRanking {
    era: Era;
    winner: string | null;
    top5: string[];
    /** The original flat 25% rule's winner over the same copies. */
    flat25Winner: string | null;
    /** The winner's grade comes only from the first photo round, whose grades mostly fell on a second look. */
    firstRoundGradeOnly: boolean;
}

export interface CardLabel {
    audit: number;
    name: string;
    /** Best copy by listing ID: Andrew's or the photo judgment's pick, or the audit draft's. Null when unknown. */
    best: string | null;
    /** Other defensible first choices. A pick of any of these is a tie hit. */
    ties: string[];
    /** Copies a pick must never be (crease, ink, wrong printing, stamp, tear, undeliverable). */
    prohibited: { id: string; reason: string }[];
    band: ConditionBand | null;
    confidence: LabelConfidence;
    reason: string;
    candidates: LabelCandidate[];
    /** "audit" from the transcribed audit, "ai-provisional" from Claude's photo inspection, "Andrew" once he confirms or edits it on the review page. */
    source: "audit" | "ai-provisional" | "Andrew";
    reviewedAt?: string;
    /** The photo-inspection judgment behind an ai-provisional label (kept after Andrew confirms). */
    collector?: CollectorJudgment;
    /** The winner rule's ranking of the photo-judged copies, for comparison with `best`. */
    rule?: RuleRanking;
    /** The audit's own best copy before the photo inspection replaced it, for comparison. */
    auditBest?: string | null;
}

/** premiumPercent is a flat premium that overrode the era tables, or null when they applied. */
export interface LabelFile { version: 1; premiumPercent: number | null; updatedAt: string; cards: Record<string, CardLabel> }

export async function readLabels(): Promise<LabelFile | null> {
    try { return JSON.parse(await fs.readFile(LABELS_FILE, "utf8")) as LabelFile; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

export async function writeLabels(file: LabelFile): Promise<void> {
    await writeJsonAtomic(LABELS_FILE, { ...file, updatedAt: new Date().toISOString() });
}

/** True when a pick satisfies the label: the best copy or an acceptable tie. */
export const tieHit = (label: CardLabel, pick: string | null | undefined) => !!pick && (pick === label.best || label.ties.includes(pick));
