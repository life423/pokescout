// The defects a seller names, each kept as its own fact beside whatever condition the copy counts as: "small crease, whitening
// on the back" is a crease and whitening. What the words rule out ("no creases", "crease-free"), warn about in general
// ("may have scratches", "do not bend"), say of the holder ("scratched case") or share with the card's name isn't one.

export type Defect = "crease" | "bend" | "dent" | "scratches" | "scuffs" | "whitening" | "edge wear" | "corner wear" | "surface wear" | "stain"
    | "water damage" | "peeling" | "tear" | "writing" | "missing piece" | "fading" | "residue";
/** `words`: the seller's own, with how bad they called it ("light scratches"). */
export interface NamedDefect { defect: Defect; words: string }

const WORDS: Record<Defect, string> = {
    crease: String.raw`creas(?:e[sd]?|ing)`,
    bend: String.raw`bends?|bent|bending`,
    dent: String.raw`dent(?:s|ed|ing)?|ding(?:s|ed)?|indents?|indentations?`,
    scratches: String.raw`scratch(?:es|ed|ing)?`,
    scuffs: String.raw`scuff(?:s|ed|ing)?`,
    whitening: String.raw`whiten(?:s|ed|ing)?`,
    "edge wear": String.raw`edge[\s-]*wear|(?:worn|chipped|frayed|rough)\s+edges?|chipp(?:ed|ing)|fray(?:ed|ing)`,
    "corner wear": String.raw`corner[\s-]*wear|(?:worn|soft|rounded|dinged)\s+corners?`,
    "surface wear": String.raw`surface[\s-]*wear`,
    stain: String.raw`stain(?:s|ed|ing)?`,
    "water damage": String.raw`water[\s-]*damaged?`,
    peeling: String.raw`peel(?:s|ing|ed)?|delaminat(?:ed|ing|ion)`,
    tear: String.raw`torn|tears?|rips?|ripped`,
    writing: String.raw`writing|written\s+on|inked|ink\s+(?:on|marks?|stains?)|(?:pen|pencil|marker)\s+marks?|sharpie`,
    "missing piece": String.raw`missing\s+(?:a\s+)?(?:small\s+)?(?:pieces?|chunks?|corners?)|(?:pieces?|chunks?|corners?)\s+(?:is\s+|are\s+)?missing|hole[\s-]*punch(?:ed)?`,
    fading: String.raw`fad(?:ed|ing)`,
    residue: String.raw`(?:sticker|tape|glue|sticky)\s+residue|residue`,
};
const DEFECTS = Object.keys(WORDS) as Defect[];
const ANY = `(?:${Object.values(WORDS).join("|")})`;
const DEGREE = String.raw`(?:(?:very|super|some|any|a|few|tiny|small|slight|minor|light|faint|major|visible|real|big|large|bad|deep|heavy|obvious|noticeable|surface|corner|edge|holo|signs?\s+of)\s+)*`;
const HOLDER = String.raw`(?:sleeves?|case|holder|slab|top\s?loader|packaging|box)`;
/** The rest of a denied list. After a bare comma, "whitening on the back" is a new remark and not part of it. */
const LISTED = String.raw`(?:\s*(?:,?\s*(?:&|\+|/|\band\b|\bor\b|\bnor\b)\s*(?:no\s+)?${DEGREE}${ANY}\b|,\s*(?:no\s+)?${DEGREE}${ANY}\b(?!\s+(?:on|along|at|in|to|near|across)\b)))*`;
const NOT_THIS_CARD: readonly RegExp[] = [
    new RegExp(String.raw`\b(?:no|not|non|never|zero|without|w\s?/?\s?o|free (?:of|from)|(?:may|might|could|can)\s+(?:have|show|contain|include))[\s-]+${DEGREE}${ANY}\b${LISTED}`, "gi"),
    new RegExp(String.raw`\b${ANY}[\s-]+free\b`, "gi"),
    new RegExp(String.raw`\b${ANY}\s+${HOLDER}\b`, "gi"),
    new RegExp(String.raw`\b${ANY}\s+(?:on|in|to)\s+(?:the\s+)?(?:\w+\s+)?${HOLDER}\b`, "gi"),
    // A store's text about cards in general, or advice to look: the whole sentence goes.
    /[^.!?;\n]*\b(?:cards?\b[^.!?;\n]{0,60}\b(?:can|may|might|could)|(?:cases?|sleeves?|holders?|slabs?)\s+(?:can|may|my|might|could)|buyers?\s+should)\b[^.!?;\n]*/gi,
    /(?<=^|[.!?;\n:])\s*(?:please\s+)?(?:inspect|check|look)\b[^.!?;\n]*/gi,
    /\bwear\s+and\s+tear\b/gi,
    // A pack is ripped open.
    /\b(?:pack|fresh)[\s-]+(?:fresh[\s-]+)?(?:rips?|ripped)\b|\b(?:rips?|ripped)\s+(?:from|out of|straight)\b/gi,
];

const blank = (text: string, pattern: RegExp) => text.replace(pattern, found => " ".repeat(found.length));

/** The text with everything that isn't a defect of this copy blanked out, letter for letter. `names`: the card's name and set. */
export function defectWords(text: string, names: readonly string[] = []): string {
    const named = names.flatMap(name => name.replace(/\([^)]*\)/g, " ").match(/[a-z0-9]+/gi) ? [name.replace(/\([^)]*\)/g, " ").match(/[a-z0-9]+/gi)!.join("[^a-z0-9]*")] : []);
    const own = named.reduce((rest, name) => blank(rest, new RegExp(`(?<![a-z0-9])${name}(?![a-z0-9])`, "gi")), text);
    return NOT_THIS_CARD.reduce(blank, own);
}

/** Every defect the words name, once each, in the order of the list above. */
export function namedDefects(text: string, names: readonly string[] = []): NamedDefect[] {
    const left = defectWords(text, names);
    return DEFECTS.flatMap(defect => {
        const found = new RegExp(String.raw`\b${DEGREE}(?:${WORDS[defect]})\b`, "i").exec(left);
        return found ? [{ defect, words: found[0].trim() }] : [];
    });
}
