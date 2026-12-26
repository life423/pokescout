// Card condition comes only from the phase 2 photo assessment. These helpers keep
// the seller's condition wording out of every AI request, so the photos decide alone.

const CONDITION_WORDS = new RegExp([
    String.raw`\bgem\s*-?\s*mint\b`,
    String.raw`\bnear\s*-?\s*mint(?:\s*(?:-|/|to)\s*mint)?\s*\+?`,
    String.raw`\bnm\s*(?:[-/]\s*(?:mt|m|mint)\b)?\s*\+?`,
    String.raw`\bmint\b\s*\+?`,
    String.raw`\b(?:lightly|moderately|heavily)\s+played\b`,
    String.raw`\bplayed\b`,
    String.raw`\b(?:lp|mp|dmg|dm)\b\s*\+?`,
    // HP is also hit points ("80 HP"); only a standalone HP is a condition word.
    String.raw`(?<!\d\s?)\bhp\b`,
    String.raw`\b(?:excellent|exc|very\s+good|vg|poor|damaged|pack\s+fresh)\b`,
    String.raw`\b(?:great|good|nice|perfect)\s+(?:condition|shape)\b`,
].join("|"), "gi");

/** The listing title with condition words removed; card name, set, number and slab grades stay. */
export function withoutConditionWording(title: string): string {
    return title.replace(CONDITION_WORDS, " ").replace(/\s{2,}/g, " ").replace(/\s+([,.;:)])/g, "$1").trim();
}

/** Item specifics without condition fields such as "Card Condition" or "Condition Description". */
export function withoutConditionSpecifics(aspects: Record<string, string>): Record<string, string> {
    return Object.fromEntries(Object.entries(aspects).filter(([key]) => !/condition/i.test(key)));
}

type ConditionClass = "mint" | "near-mint" | "lightly-played" | "moderately-played" | "heavily-played" | "damaged";
/** Card shops also write "DM" for damaged: in capitals, right after the card number or on its own at the end or before a dash or bracket.
 * With a word of asking beside it, it means a message. Dragon Majesty shortens to it too. */
const DM = /(?:(?<=[\d\])]\s*)\bDM\b|\bDM\b(?=\s*(?:$|[-–,/|)\]])))/g, DRAGON_MAJESTY = /dragon majesty|\d\s*\/\s*70\b/i;
const ASKED_BEFORE = /\b(?:please|pls|just|or|can|send|open|offers?|via|by|my|a|me|to|ask|contact)\s+$/i;
const ASKED_AFTER = /^\s*(?:[:'’?!]|[-–,]?\s*(?:me|us|for|to|with|if|before|offers?|your|any|open|welcome|and|or|questions?|deals?|info|details|prices?|trades?|now|first|please|pls)\b)/i;
/** The title with a "DM" that means damaged written as "DMG". */
export const spellOutDamaged = (title: string) => DRAGON_MAJESTY.test(title) ? title
    : title.replace(DM, (word, at: number) => ASKED_BEFORE.test(title.slice(0, at)) || ASKED_AFTER.test(title.slice(at + word.length)) ? word : "DMG");
/** A seller's explicit condition label is a conflict check, never a grade.
 * Only inspect the listing title and condition field, not boilerplate guides. */
export function listedAsDamaged(title: string, condition?: string | null): boolean {
    return [title, condition ?? ""].some(text => spellOutDamaged(text).split(/[.!?;|]|\b(?:but|however)\b/i).some(part => {
        const clause = part.replace(/\b(?:damaged|dmg)\s+(?:sleeve|case|holder|slab|toploader|packaging|box)\b/gi, "")
            .replace(/\b(?:sleeve|case|holder|slab|toploader|packaging|box)\s+(?:is\s+)?damaged\b/gi, "");
        return /\b(?:damaged|dmg)\b/i.test(clause) &&
            !/\b(?:never|not|no|possibly|might be|may be|could be)\s+(?:badly\s+)?(?:damaged|dmg)\b/i.test(clause);
    }));
}

/** The seller's own word for heavy play. "80 HP" is hit points, not a condition. */
export function heavyPlayWord(value: string): string | undefined {
    const text = value.replace(/(?<!\/)\b\d+\s*hp\b|\bhp\s*\d+\b/gi, "")
        .replace(/\b(?:not|no|without)\s+(?:heavily[ -]played|heavy play|hp)\b/gi, "");
    return /\b(?:heavily[ -]played|heavy play|hp)\b/i.exec(text)?.[0];
}

/** Buyer-facing warning. Do not convert the seller's words into a photo grade. */
export function sellerDamageWarning(title: string, label: string | null | undefined): boolean {
    return sellerWarningText(title, label) !== null;
}

export function sellerWarningText(title: string, label?: string | null): string | null {
    const condition = label?.trim() ?? "";
    if (listedAsDamaged(condition)) return `Seller’s condition is “${condition}”.`;
    if (listedAsDamaged(title)) {
        const short = /\bdmg\b/i.exec(title)?.[0].toUpperCase() ?? (spellOutDamaged(title) === title ? null : "DM");
        return short ? `Seller’s title says “${short}” (damaged).` : "Seller’s title says “Damaged”.";
    }
    if (heavyPlayWord(condition)) return `Seller’s condition is “${condition}”.`;
    const word = heavyPlayWord(title);
    return word ? `Seller’s title says “${word}”${/^hp$/i.test(word) ? " (heavily played)" : ""}.` : null;
}

/** Display only: the class a seller's eBay label claims. */
export function sellerConditionClass(label: string | null | undefined): ConditionClass | null {
    const value = (label ?? "").toLowerCase();
    if (/\bnear[\s-]*mint\b|\bnm\b/.test(value)) return "near-mint";
    if (/\bmint\b/.test(value)) return "mint";
    if (/\blightly played\b|\bexcellent\b/.test(value)) return "lightly-played";
    if (/\bmoderately played\b|\bvery good\b/.test(value)) return "moderately-played";
    if (/\bheavily played\b|\bpoor\b/.test(value)) return "heavily-played";
    if (/\bdamaged\b/.test(value)) return "damaged";
    return null;
}

/** Display only: whether the photos bear out the seller's label. "Near mint or better" leaves room for Mint. Without a label there is nothing to differ from. */
export function agreesWithSeller(label: string | null | undefined, condition: string): boolean {
    const claimed = sellerConditionClass(label);
    return claimed === null || claimed === condition ||
        condition === "mint" && claimed === "near-mint" && /\bor better\b/i.test(label ?? "");
}

type Graded = { condition: ConditionClass | null; grade: number | null; cgcGrade?: number | null; summary: string };
/** A mixed title counts as the better of its words: "HP/DMG" as heavily played, "MP/HP" as moderately played. Any better word sets no limit. */
const BETTER_CLAIM = /\b(?:near[ -]?mint|nm|mint|excellent|lightly[ -]played|lp)\b/i, MODERATE_CLAIM = /\b(?:moderately[ -]played|mp)\b/i;
/** The highest PSA and CGC grades the photo rules allow a copy in each condition. */
const CEILING_GRADES = { "moderately-played": [5, 5.5], "heavily-played": [4, 4.5], damaged: [3, 3] } as const;
type SellerCeiling = keyof typeof CEILING_GRADES;
const WORST_FIRST: (ConditionClass | null)[] = ["damaged", "heavily-played", "moderately-played"];
const NO_CLAIM = /\b(?:not|no|non|isn'?t|never)\s+(?:quite\s+)?(?:near[ -]?mint|nm|mint|lp|mp)\b/gi;
/** The best class left open by a seller who says "Heavily played" or "Damaged", in the condition field or the title. */
export function sellerCeiling(title: string, label?: string | null): SellerCeiling | null {
    const field = label ?? "", texts = [field, title].filter(text => heavyPlayWord(text) || listedAsDamaged(text));
    const claims = texts.map(text => text.replace(NO_CLAIM, ""));
    if (!texts.length || claims.some(text => BETTER_CLAIM.test(text))) return null;
    if (claims.some(text => MODERATE_CLAIM.test(text))) return "moderately-played";
    return texts.some(text => heavyPlayWord(text)) ? "heavily-played" : "damaged";
}

const CLASS_NAME = "near[ -]?mint|mint|(?:lightly|moderately|heavily)[ -]played|damaged|NM|LP|MP";
/** A clause that sums the card up, not one that says where wear is: "supports a lightly played assessment", "overall damaged". */
const VERDICT = new RegExp(`\\b((?:supports?|suggests?|indicates?|fits?|matches|is|are|appears?|looks?|makes?|places?|keeps?|puts?|consistent with|overall)\\b[^.!?;]*?)(["“”']?)\\b(${CLASS_NAME})(?:(?:\\s*(?:/|–|-)\\s*|\\s+(?:to|or)\\s+)(${CLASS_NAME}))?\\b(?=["“”']?\\s*(?:$|[.!?;,)]|and\\b|with\\b|but\\b|based\\b|rather\\b|because\\b|due\\b|overall\\b|for\\b|card\\b|copy\\b|condition\\b|assessment\\b|estimate\\b|grade\\b|range\\b|level\\b|territory\\b))`, "gi");
const SHORT_CLASS: Record<string, ConditionClass> = { nm: "near-mint", lp: "lightly-played", mp: "moderately-played" };
const className = (word: string) => SHORT_CLASS[word.toLowerCase()] ?? word.toLowerCase().replace(/^near ?mint$/, "near-mint").replace(" ", "-");
const DENIED = /\b(?:not|no|never|below|under|than|short of|out of|from|without|isn[’']t)\s+(?:an?\s+|quite\s+)*$/i;
/** "Whitening keeps it out of near mint", below a near mint grade: the next condition up is what it is kept out of. */
const KEPT_OUT = new RegExp(`\\b((?:keeps?|kept|holds?|held)\\b[^.!?;,]{0,30}?\\b(?:out of|below|short of|from)\\s+(?:an?\\s+)?)(${CLASS_NAME})\\b`, "i");
const NEXT_UP: Record<string, string> = { "near-mint": "mint", "lightly-played": "near mint", "moderately-played": "lightly played", "heavily-played": "moderately played" };
/** The grade settles the condition, so the notes that explain it can't sum the card up as another one.
 * Only that name changes: the wear the notes describe stays as it was read. */
export function agreeingNotes<T extends Graded & { findings: { detail: string }[] }>(assessment: T): T {
    const condition = assessment.grade === null ? null : assessment.condition;
    if (!condition) return assessment;
    const agree = (text: string) => text.split(/(?<=[.!?;])(?=\s)/).map(clause => /^\s*The seller calls it /.test(clause) ? clause
        : clause.replace(KEPT_OUT, (phrase, before: string, name: string) => className(name) !== condition || !NEXT_UP[condition] ? phrase
            : before + (/^[A-Z]/.test(name) ? NEXT_UP[condition]!.replace(/\b[a-z]/g, letter => letter.toUpperCase()) : NEXT_UP[condition]!)).replace(VERDICT, (phrase, before: string, quote: string, first: string, second?: string) => {
            if (DENIED.test(before) || [first, second].some(name => name && className(name) === condition)) return phrase;
            const name = condition.replace("-", " "), titled = /^[A-Z]/.test(first);
            return before + quote + (titled ? name.replace(/\b[a-z]/g, letter => letter.toUpperCase()) : name);
        })).join("");
    const summary = agree(assessment.summary), findings = assessment.findings.map(item => {
        const detail = agree(item.detail);
        return detail === item.detail ? item : { ...item, detail };
    });
    return summary === assessment.summary && findings.every((item, index) => item === assessment.findings[index]) ? assessment : { ...assessment, summary, findings };
}

/** "Excellent" as a condition, not praise for one thing about the card: "excellent centering". */
const PRAISE = /\bexcellent\b(?!\s*(?:$|[)\],;:|/.!–-]|condition\b|shape\b))/gi;
const CLEAN_CLAIM = /\b(?:near[ -]?mint|nm|mint)\b/i;
/** Other words sellers use for these conditions, written as the usual ones. eBay's own "Very good" is its moderately played. */
const inUsualWords = (text: string) => text.replace(PRAISE, "")
    .replace(/\b(?:slightly[ -]played|light play)\b/gi, "LP")
    .replace(/\b(?:very good|vg)\b(?=\s*(?:$|[)\],;:|/.!+–-]|condition\b|shape\b))/gi, "MP")
    .replace(/(?<!\b(?:not|never|no|lightly|moderately|heavily|barely|hardly)[ -]+)\bplayed\b(?!\s+with\b)/gi, "MP");
/** What the seller calls a played or damaged copy, or null when nothing says so or the same words also say near mint.
 * The title is the seller's own and counts first: many leave eBay's field at "Near mint or better". */
export function sellerPlayWords(title: string, condition?: string | null): string | null {
    const own = inUsualWords(title.replace(NO_CLAIM, "")), field = inUsualWords((condition ?? "").replace(NO_CLAIM, ""));
    const played = (text: string) => BETTER_CLAIM.test(text) || MODERATE_CLAIM.test(text) || Boolean(heavyPlayWord(text)) || listedAsDamaged(text);
    if (CLEAN_CLAIM.test(own)) return null;
    return played(own) ? own : !CLEAN_CLAIM.test(field) && played(field) ? field : null;
}

/** The best condition a played or damaged copy's seller names, or null when nothing says it is worse than near mint. */
export function sellerCondition(title: string, condition?: string | null): "LP" | "MP" | "HP" | "DMG" | null {
    const words = sellerPlayWords(title, condition);
    return !words ? null : BETTER_CLAIM.test(words) ? "LP" : MODERATE_CLAIM.test(words) ? "MP" : heavyPlayWord(words) ? "HP" : "DMG";
}

/** Said of a copy whose seller names a crease that our photo grade didn't find, so the buyer isn't surprised by it. */
export const SELLER_CREASE = "Seller mentions a crease.";

/** A copy its seller calls Heavily played or Damaged is never shown as better than that. No seller's word raises a grade. */
export function withinSellerCeiling<T extends Graded>(assessment: T, title: string, label?: string | null): T {
    const ceiling = assessment.condition && assessment.grade !== null ? sellerCeiling(title, label) : null;
    if (!ceiling) return assessment;
    const [psa, cgc] = CEILING_GRADES[ceiling], shown = WORST_FIRST.indexOf(assessment.condition);
    const lower = shown >= 0 && shown < WORST_FIRST.indexOf(ceiling) ? assessment.condition : ceiling;
    const cgcGrade = typeof assessment.cgcGrade === "number" ? Math.min(assessment.cgcGrade, cgc) : assessment.cgcGrade;
    if (lower === assessment.condition && assessment.grade! <= psa && cgcGrade === assessment.cgcGrade) return assessment;
    const reason = `The seller calls it ${ceiling.replace("-", " ")}${ceiling === "moderately-played" ? " at best" : ""}, so it isn’t shown as better than that.`;
    return { ...assessment, condition: lower, grade: Math.min(assessment.grade!, psa), ...(cgcGrade !== undefined && { cgcGrade }),
        summary: assessment.summary.includes(reason) ? assessment.summary : `${assessment.summary} ${reason}`.trim() };
}

/** With several copies for sale, the photos show one of them and the buyer may get another. So the listing counts as near mint
 * at best, or lightly played when its seller says so. Alakazam 1/110, December 26: a photo graded 9 led with 4 for sale. */
export function withinSeveralCopies<T extends Graded>(assessment: T, copies: number | undefined, title: string, label?: string | null): T {
    if (!copies || copies < 2 || !assessment.condition || assessment.grade === null) return assessment;
    const played = [label ?? "", title].some(text => /\b(?:lightly[ -]played|lp)\b/i.test(text.replace(NO_CLAIM, "")));
    const [psa, cgc, condition] = played ? [6, 6.5, "lightly-played"] as const : [7, 7.5, "near-mint"] as const;
    if (assessment.grade <= psa) return assessment;
    return { ...assessment, condition, grade: psa, ...(typeof assessment.cgcGrade === "number" && { cgcGrade: Math.min(assessment.cgcGrade, cgc) }),
        summary: `${assessment.summary} The seller has several of these, so the one you get may not be the one in the photos.`.trim() };
}
