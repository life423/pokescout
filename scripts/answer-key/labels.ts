// The human answer key: data/answer-key/labels.json. One entry per audit card.
import fs from "node:fs/promises";
import { writeJsonAtomic } from "../../server/lib/atomic-json.ts";
import { LABELS_FILE } from "./config.ts";
import type { ConditionBand } from "./winner-rule.ts";

export type LabelConfidence = "sure" | "needs-Andrew";

export interface LabelCandidate {
    id: string;
    band: ConditionBand | null;
    /** Who supplied the band: the audit notes, Andrew, or the saved model reading (weakest). */
    bandSource: "audit" | "Andrew" | "model" | null;
    delivered: number | null;
    note: string;
}

export interface CardLabel {
    audit: number;
    name: string;
    /** Best copy by listing ID, chosen by the winner rule over the acceptable candidates. Null when unknown. */
    best: string | null;
    /** Other defensible first choices. A pick of any of these is a tie hit. */
    ties: string[];
    /** Copies a pick must never be (crease, ink, wrong printing, stamp, tear, undeliverable). */
    prohibited: { id: string; reason: string }[];
    band: ConditionBand | null;
    confidence: LabelConfidence;
    reason: string;
    candidates: LabelCandidate[];
    /** "audit" until Andrew confirms or edits it on the review page. */
    source: "audit" | "Andrew";
    reviewedAt?: string;
}

export interface LabelFile { version: 1; premiumPercent: number; updatedAt: string; cards: Record<string, CardLabel> }

export async function readLabels(): Promise<LabelFile | null> {
    try { return JSON.parse(await fs.readFile(LABELS_FILE, "utf8")) as LabelFile; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
}

export async function writeLabels(file: LabelFile): Promise<void> {
    await writeJsonAtomic(LABELS_FILE, { ...file, updatedAt: new Date().toISOString() });
}

/** True when a pick satisfies the label: the best copy or an acceptable tie. */
export const tieHit = (label: CardLabel, pick: string | null | undefined) => !!pick && (pick === label.best || label.ties.includes(pick));
