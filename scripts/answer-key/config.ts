// Shared settings for the ungraded deal answer key (docs/ungraded-foundation-audit.md, step 1).
// Everything this tool writes is private evidence and stays in the gitignored
// data/answer-key folder: listing IDs, prices, photos, labels and reports.
import path from "node:path";
import { ROOT } from "../../server/lib/paths.ts";
import { eraOf, type Era } from "./winner-rule.ts";

/** Where snapshots, labels, photos and reports live. Override to share one copy between checkouts. */
export const ANSWER_KEY_DIR = process.env.POKESCOUT_ANSWER_KEY_DIR ? path.resolve(process.env.POKESCOUT_ANSWER_KEY_DIR) : path.join(ROOT, "data", "answer-key");
export const SNAPSHOT_DIR = path.join(ANSWER_KEY_DIR, "snapshots");
export const LABELS_FILE = path.join(ANSWER_KEY_DIR, "labels.json");
export const AUDIT_EVIDENCE_FILE = path.join(ANSWER_KEY_DIR, "audit-evidence.json");
export const HOLDOUT_FILE = path.join(ANSWER_KEY_DIR, "holdout.json");
export const PHOTO_DIR = path.join(ANSWER_KEY_DIR, "photos");
export const REPORT_DIR = path.join(ANSWER_KEY_DIR, "reports");
/** Blind inspection packets (lettered copies, contact sheets) and the judgments written against them. */
export const INSPECT_DIR = path.join(ANSWER_KEY_DIR, "inspect");
export const JUDGMENT_DIR = path.join(ANSWER_KEY_DIR, "judgments");
/** Second round: the current top three re-judged blind among uninspected copies that cost no more. */
export const INSPECT_ROUND2_DIR = path.join(ANSWER_KEY_DIR, "inspect-round2");
export const JUDGMENT_ROUND2_DIR = path.join(ANSWER_KEY_DIR, "judgments-round2");
/** Third read of the copies still in contention, and tiebreaks where it disagreed. */
export const INSPECT_ROUND3_DIR = path.join(ANSWER_KEY_DIR, "round3", "inspect");
export const READS_ROUND3_DIR = path.join(ANSWER_KEY_DIR, "round3", "reads");
export const TIEBREAK_DIR = path.join(ANSWER_KEY_DIR, "tiebreaks");
export const ROUND2_SAMPLE_FILE = path.join(ANSWER_KEY_DIR, "round2-sample.json");

/** Buyer ZIPs never enter the answer key. Every saved destination becomes this token. */
export const DESTINATION_TOKEN = "search-destination";

export interface AnswerKeyCard {
    /** The card's number in the 30- and 50-card audits. */
    audit: number;
    slug: string;
    name: string;
    number: string;
    set: string;
    /** Which condition premiums apply. */
    era: Era;
}

const card = (audit: number, name: string, number: string, set: string): AnswerKeyCard =>
    ({ audit, name, number, set, era: eraOf(set), slug: `${String(audit).padStart(2, "0")}-${`${name} ${number}`.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "")}` });

/** The 50 audited English Unlimited holo searches, in audit order. */
export const AUDIT_CARDS: readonly AnswerKeyCard[] = [
    card(1, "Chansey", "3/102", "Base Set"), card(2, "Clefairy", "5/102", "Base Set"), card(3, "Hitmonchan", "7/102", "Base Set"),
    card(4, "Moltres", "12/62", "Fossil"), card(5, "Magneton", "9/102", "Base Set"), card(6, "Nidoking", "11/102", "Base Set"),
    card(7, "Zapdos", "16/102", "Base Set"), card(8, "Clefable", "1/64", "Jungle"), card(9, "Electrode", "2/64", "Jungle"),
    card(10, "Flareon", "3/64", "Jungle"), card(11, "Jolteon", "4/64", "Jungle"), card(12, "Kangaskhan", "5/64", "Jungle"),
    card(13, "Mr. Mime", "6/64", "Jungle"), card(14, "Nidoqueen", "7/64", "Jungle"), card(15, "Pidgeot", "8/64", "Jungle"),
    card(16, "Pinsir", "9/64", "Jungle"), card(17, "Scyther", "10/64", "Jungle"), card(18, "Snorlax", "11/64", "Jungle"),
    card(19, "Venomoth", "13/64", "Jungle"), card(20, "Victreebel", "14/64", "Jungle"), card(21, "Vileplume", "15/64", "Jungle"),
    card(22, "Wigglytuff", "16/64", "Jungle"), card(23, "Aerodactyl", "1/62", "Fossil"), card(24, "Articuno", "2/62", "Fossil"),
    card(25, "Ditto", "3/62", "Fossil"), card(26, "Dragonite", "4/62", "Fossil"), card(27, "Haunter", "6/62", "Fossil"),
    card(28, "Hitmonlee", "7/62", "Fossil"), card(29, "Hypno", "8/62", "Fossil"), card(30, "Kabutops", "9/62", "Fossil"),
    card(31, "Dark Alakazam", "1/82", "Team Rocket"), card(32, "Dark Arbok", "2/82", "Team Rocket"), card(33, "Dark Dragonite", "5/82", "Team Rocket"),
    card(34, "Dark Dugtrio", "6/82", "Team Rocket"), card(35, "Dark Golbat", "7/82", "Team Rocket"), card(36, "Dark Gyarados", "8/82", "Team Rocket"),
    card(37, "Dark Hypno", "9/82", "Team Rocket"), card(38, "Dark Machamp", "10/82", "Team Rocket"), card(39, "Dark Slowbro", "12/82", "Team Rocket"),
    card(40, "Dark Weezing", "14/82", "Team Rocket"), card(41, "Azumarill", "2/111", "Neo Genesis"), card(42, "Bellossom", "3/111", "Neo Genesis"),
    card(43, "Heracross", "6/111", "Neo Genesis"), card(44, "Jumpluff", "7/111", "Neo Genesis"), card(45, "Kingdra", "8/111", "Neo Genesis"),
    card(46, "Meganium", "10/111", "Neo Genesis"), card(47, "Pichu", "12/111", "Neo Genesis"), card(48, "Skarmory", "13/111", "Neo Genesis"),
    card(49, "Slowking", "14/111", "Neo Genesis"), card(50, "Steelix", "15/111", "Neo Genesis"),
];

/** Reserved for one final fresh-search check. Never snapshot, label or tune on these. */
export const HOLDOUT_CARDS: readonly Omit<AnswerKeyCard, "audit" | "slug" | "era">[] = [
    { name: "Ninetales", number: "12/102", set: "Base Set" },
    { name: "Gyarados", number: "6/102", set: "Base Set" },
    { name: "Venusaur", number: "15/102", set: "Base Set" },
    { name: "Zapdos", number: "15/62", set: "Fossil" },
    { name: "Magneton", number: "11/62", set: "Fossil" },
    { name: "Raichu", number: "14/62", set: "Fossil" },
    { name: "Muk", number: "13/62", set: "Fossil" },
    { name: "Dark Magneton", number: "11/82", set: "Team Rocket" },
    { name: "Dark Vileplume", number: "13/82", set: "Team Rocket" },
    { name: "Ampharos", number: "1/111", set: "Neo Genesis" },
];

/** The criteria every audit search used: English Unlimited holo, ungraded, no price limits. */
export const auditCriteria = (target: Pick<AnswerKeyCard, "name" | "number" | "set">) => ({
    name: target.name, year: 0, number: target.number, set: target.set, grade: "", finish: "holo", condition: "any",
    grader: "raw", edition: "unlimited", minPrice: null, maxPrice: null,
}) as const;

const cardKey = (name: unknown, number: unknown, set: unknown) => [String(name ?? "").trim().toLowerCase(),
    String(number ?? "").trim().split("/").map(part => part.replace(/^0+(?=\d)/, "")).join("/"), String(set ?? "").trim().toLowerCase()].join("|");
/** Same name, collector number (leading zeros ignored) and set. */
export const sameCard = (criteria: { name?: string; number?: string; set?: string } | null | undefined, target: Pick<AnswerKeyCard, "name" | "number" | "set">) =>
    !!criteria && cardKey(criteria.name, criteria.number, criteria.set) === cardKey(target.name, target.number, target.set);
/** Any earlier search of this card, even one with a missing or different set name. */
export const searchedBefore = (criteria: { name?: string; number?: string } | null | undefined, target: Pick<AnswerKeyCard, "name" | "number">) =>
    !!criteria && cardKey(criteria.name, criteria.number, "") === cardKey(target.name, target.number, "");

export function argument(name: string, fallback?: string): string | undefined {
    const index = process.argv.indexOf(`--${name}`);
    if (index >= 0) return process.argv[index + 1];
    const inline = process.argv.find(arg => arg.startsWith(`--${name}=`));
    return inline ? inline.slice(name.length + 3) : fallback;
}
