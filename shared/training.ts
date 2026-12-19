import { CONDITION_CODES, type ConditionCode } from "./photo-grade.ts";

// Training photo intake: the owner's own card photos, split into one straightened crop per card,
// labeled by the cheap model and confirmed by the owner on the review page. Confirmed labels are
// the ground truth Pokescout's own grader trains on. eBay listing photos never enter it (eBay's license).

export const SLAB_GRADERS = ["PSA", "CGC", "BGS", "SGC", "TAG"] as const;
export type SlabGrader = typeof SLAB_GRADERS[number];
export type CardSide = "front" | "back";
export type Holder = "raw" | "slab";
export type Finish = "holo" | "reverse-holo" | "non-holo";

export interface TrainingCard { name: string | null; number: string | null; set: string | null; finish: Finish | null; firstEdition: boolean | null }
/** What a crop shows. Every field may be unknown (null). */
export interface TrainingLabel {
    side: CardSide | null;
    holder: Holder | null;
    card: TrainingCard;
    /** For a slab: the grader and grade printed on its label, such as PSA "9" or CGC "9.5". */
    grader: SlabGrader | null;
    grade: string | null;
    /** For a raw card: its condition. */
    condition: ConditionCode | null;
}
export interface AutoLabel extends TrainingLabel {
    /** False when the crop is not one whole card or slab: a cut-off card, an artwork box, two cards. */
    wholeItem: boolean;
    source: "ai" | "photo-label";
    model: string | null;
    costUsd: number;
}
export type RejectReason = "not-a-card" | "bad-crop" | "duplicate";
export interface Review extends TrainingLabel { status: "confirmed" | "rejected"; reason: RejectReason | null; at: string }

/** What the owner said about a photo by the folder he dropped it in, such as inbox\psa-9 or inbox\base-set-charizard.
 * It comes from him, so it counts as confirmed. */
export interface FolderHints { side?: CardSide; holder?: Holder; grader?: SlabGrader; grade?: string; condition?: ConditionCode; card?: string }

export interface TrainingCrop {
    id: string;
    sheetId: string;
    index: number;
    row: number;
    column: number;
    kind: "card" | "slab";
    width: number;
    height: number;
    /** The photo it came from, relative to the training folder. */
    source: string;
    /** Another crop this is a repeat shot of, when the same photo was taken twice. */
    duplicateOf: string | null;
    hints: FolderHints;
    auto: AutoLabel | null;
    review: Review | null;
}
export interface TrainingSummary {
    folder: string | null;
    crops: number; confirmed: number; rejected: number; toReview: number; inbox: number; sheets: number; closeUps: number;
}

const CONDITION_WORDS: Record<string, ConditionCode> = {
    nm: "NM", "near-mint": "NM", mint: "NM", lp: "LP", "lightly-played": "LP", mp: "MP", "moderately-played": "MP",
    hp: "HP", "heavily-played": "HP", dmg: "DMG", damaged: "DMG",
};
export function validGrade(grade: string): boolean { return /^(?:10|[1-9](?:\.5)?)$/.test(grade); }

/** Reads hints from the folders between the inbox and the photo, outermost first; an inner folder wins.
 * "psa-9", "cgc 9.5", "nm", "back", "raw", "slab"; any other name is the card, with dashes as spaces. */
export function parseFolderHints(folders: string[]): FolderHints {
    const hints: FolderHints = {};
    for (const folder of folders) {
        const words: string[] = [];
        for (const part of folder.toLowerCase().split(/[\s_,+]+/).filter(Boolean)) {
            const grade = /^(psa|cgc|bgs|sgc|tag)-?(\d+(?:\.5)?)$/.exec(part);
            if (grade && validGrade(grade[2]!)) { hints.grader = grade[1]!.toUpperCase() as SlabGrader; hints.grade = grade[2]; hints.holder = "slab"; continue; }
            if (CONDITION_WORDS[part]) { hints.condition = CONDITION_WORDS[part]; hints.holder ??= "raw"; continue; }
            if (part === "front" || part === "fronts") { hints.side = "front"; continue; }
            if (part === "back" || part === "backs") { hints.side = "back"; continue; }
            if (part === "raw" || part === "slab" || part === "slabs") { hints.holder = part === "raw" ? "raw" : "slab"; continue; }
            words.push(part);
        }
        // "psa 9" with a space reads as two words.
        const joined = words.join(" ").replace(/\b(psa|cgc|bgs|sgc|tag)\s+(10|[1-9](?:\.5)?)\b/, (_, grader: string, grade: string) => {
            hints.grader = grader.toUpperCase() as SlabGrader; hints.grade = grade; hints.holder = "slab"; return "";
        }).replace(/-/g, " ").replace(/\s+/g, " ").trim();
        if (joined) hints.card = joined;
    }
    return hints;
}

/** The label a crop counts as: the owner's review, else his folder hints over the model's guess. */
export function effectiveLabel(crop: Pick<TrainingCrop, "auto" | "review" | "hints">): TrainingLabel {
    if (crop.review) return crop.review;
    const empty: TrainingLabel = { side: null, holder: null, card: { name: null, number: null, set: null, finish: null, firstEdition: null }, grader: null, grade: null, condition: null };
    const base = crop.auto ?? empty, hints = crop.hints;
    return {
        side: hints.side ?? base.side, holder: hints.holder ?? base.holder, card: base.card,
        grader: hints.grader ?? base.grader, grade: hints.grade ?? base.grade, condition: hints.condition ?? base.condition,
    };
}

/** Checks a review sent from the page. Null when it is malformed. */
export function parseReview(input: unknown, at: string): Review | null {
    if (!input || typeof input !== "object" || Array.isArray(input)) return null;
    const value = input as Record<string, unknown>;
    const text = (item: unknown, max: number) => item === null || item === undefined || item === "" ? null : typeof item === "string" && item.length <= max && !/[\u0000-\u001f]/.test(item) ? item.trim() || null : undefined;
    const status = value.status;
    if (status !== "confirmed" && status !== "rejected") return null;
    const reason = value.reason ?? null;
    if (status === "rejected" ? !["not-a-card", "bad-crop", "duplicate"].includes(reason as string) : reason !== null) return null;
    const card = (value.card ?? {}) as Record<string, unknown>;
    if (typeof card !== "object" || Array.isArray(card)) return null;
    const name = text(card.name, 100), number = text(card.number, 30), set = text(card.set, 100), grade = text(value.grade, 4);
    if ([name, number, set, grade].includes(undefined)) return null;
    const finish = card.finish ?? null, firstEdition = card.firstEdition ?? null;
    if (finish !== null && !["holo", "reverse-holo", "non-holo"].includes(finish as string)) return null;
    if (firstEdition !== null && typeof firstEdition !== "boolean") return null;
    const side = value.side ?? null, holder = value.holder ?? null, grader = value.grader ?? null, condition = value.condition ?? null;
    if (side !== null && side !== "front" && side !== "back") return null;
    if (holder !== null && holder !== "raw" && holder !== "slab") return null;
    if (grader !== null && !SLAB_GRADERS.includes(grader as SlabGrader)) return null;
    if (grade !== null && !validGrade(grade!)) return null;
    if (condition !== null && !CONDITION_CODES.includes(condition as ConditionCode)) return null;
    return {
        status, reason: reason as RejectReason | null, at,
        side: side as CardSide | null, holder: holder as Holder | null,
        card: { name: name!, number: number!, set: set!, finish: finish as Finish | null, firstEdition: firstEdition as boolean | null },
        // A slab has a grade, not a condition; a raw card the other way round.
        grader: holder === "raw" ? null : grader as SlabGrader | null, grade: holder === "raw" ? null : grade!,
        condition: holder === "slab" ? null : condition as ConditionCode | null,
    };
}
