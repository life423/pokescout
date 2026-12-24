// Card condition comes only from the phase 2 photo assessment. These helpers keep
// the seller's condition wording out of every AI request, so the photos decide alone.

const CONDITION_WORDS = new RegExp([
    String.raw`\bgem\s*-?\s*mint\b`,
    String.raw`\bnear\s*-?\s*mint(?:\s*(?:-|/|to)\s*mint)?\s*\+?`,
    String.raw`\bnm\s*(?:[-/]\s*(?:mt|m|mint)\b)?\s*\+?`,
    String.raw`\bmint\b\s*\+?`,
    String.raw`\b(?:lightly|moderately|heavily)\s+played\b`,
    String.raw`\bplayed\b`,
    String.raw`\b(?:lp|mp|dmg)\b\s*\+?`,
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
/** A seller's explicit condition label is a conflict check, never a grade.
 * Only inspect the listing title and condition field, not boilerplate guides. */
export function listedAsDamaged(title: string, condition?: string | null): boolean {
    return [title, condition ?? ""].some(text => text.split(/[.!?;|]|\b(?:but|however)\b/i).some(part => {
        const clause = part.replace(/\b(?:damaged|dmg)\s+(?:sleeve|case|holder|slab|toploader|packaging|box)\b/gi, "")
            .replace(/\b(?:sleeve|case|holder|slab|toploader|packaging|box)\s+(?:is\s+)?damaged\b/gi, "");
        return /\b(?:damaged|dmg)\b/i.test(clause) &&
            !/\b(?:never|not|no|possibly|might be|may be|could be)\s+(?:badly\s+)?(?:damaged|dmg)\b/i.test(clause);
    }));
}

/** Buyer-facing warning. Do not convert the seller's words into a photo grade. */
export function sellerDamageWarning(title: string, label: string | null | undefined): boolean {
    return sellerWarningText(title, label) !== null;
}

export function sellerWarningText(title: string, label?: string | null): string | null {
    const condition = label?.trim() ?? "";
    if (listedAsDamaged(condition)) return `Seller’s condition is “${condition}”.`;
    if (listedAsDamaged(title)) {
        const dmg = /\bdmg\b/i.test(title);
        return dmg ? "Seller’s title says “DMG” (damaged)." : "Seller’s title says “Damaged”.";
    }
    function heavyPlay(value: string) {
        const text = value.replace(/(?<!\/)\b\d+\s*hp\b|\bhp\s*\d+\b/gi, "")
            .replace(/\b(?:not|no|without)\s+(?:heavily[ -]played|heavy play|hp)\b/gi, "");
        return /\b(?:heavily[ -]played|heavy play|hp)\b/i.exec(text)?.[0];
    }
    if (heavyPlay(condition)) return `Seller’s condition is “${condition}”.`;
    const word = heavyPlay(title);
    return word ? `Seller’s title says “${word}”${/^hp$/i.test(word) ? " (heavily played)" : ""}.` : null;
}

/** Display only: the class a seller's eBay label claims. */
export function sellerConditionClass(label: string | null | undefined): ConditionClass | null {
    const value = (label ?? "").toLowerCase();
    if (/\bnear\s*mint\b|\bnm\b/.test(value)) return "near-mint";
    if (/\bmint\b/.test(value)) return "mint";
    if (/\blightly played\b|\bexcellent\b/.test(value)) return "lightly-played";
    if (/\bmoderately played\b|\bvery good\b/.test(value)) return "moderately-played";
    if (/\bheavily played\b|\bpoor\b/.test(value)) return "heavily-played";
    if (/\bdamaged\b/.test(value)) return "damaged";
    return null;
}

const CONDITION_RANK: ConditionClass[] = ["mint", "near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"];
/** Photo estimates cannot sit above a seller's own Heavily Played or Damaged declaration. */
const SELLER_CEILING_GRADES = { "heavily-played": { psa: 4, cgc: 4.5 }, damaged: { psa: 3, cgc: 3 } } as const;

export type SellerWearCeiling = keyof typeof SELLER_CEILING_GRADES;

/** A seller's Heavily Played / Damaged declaration is a ceiling, never a grade.
 * Near Mint and Lightly Played claims cannot raise a photo reading. */
export function sellerDeclaredCeiling(title: string, condition?: string | null): SellerWearCeiling | null {
    if (listedAsDamaged(title, condition) || sellerConditionClass(condition) === "damaged") return "damaged";
    if (sellerConditionClass(condition) === "heavily-played") return "heavily-played";
    return sellerDamageWarning(title, condition) ? "heavily-played" : null;
}

type CeilingAssessment = {
    condition: ConditionClass | null;
    grade: number | null;
    cgcGrade?: number | null;
};

/** Cap a Find photo grade so it cannot be shown or ranked above the seller's HP/Damaged declaration. */
export function applySellerConditionCeiling<T extends CeilingAssessment>(assessment: T, title: string, condition?: string | null): T {
    if (!assessment.condition || assessment.grade == null) return assessment;
    const ceiling = sellerDeclaredCeiling(title, condition);
    if (!ceiling) return assessment;
    const nextCondition = CONDITION_RANK.indexOf(assessment.condition) < CONDITION_RANK.indexOf(ceiling) ? ceiling : assessment.condition;
    const limits = SELLER_CEILING_GRADES[ceiling];
    const nextGrade = Math.min(assessment.grade, limits.psa);
    const nextCgc = typeof assessment.cgcGrade === "number" ? Math.min(assessment.cgcGrade, limits.cgc) : assessment.cgcGrade;
    if (nextCondition === assessment.condition && nextGrade === assessment.grade && nextCgc === assessment.cgcGrade) return assessment;
    return { ...assessment, condition: nextCondition, grade: nextGrade, ...(assessment.cgcGrade !== undefined && { cgcGrade: nextCgc }) };
}
