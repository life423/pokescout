import type { MintOutcome } from "./mint-check.ts";

/** Whether the PSA and CGC numbers our photo check gives a card outside a slab are shown. Off: people see its condition instead,
 * on every page. The numbers are still made, saved and used to rank copies, so turning this on brings them all back, on old
 * results too. A slab's own label always shows. */
export const PHOTO_GRADES_SHOWN: boolean = false;

const NUMBER = "(?:10|[1-9](?:\\.5)?)(?![\\d/]|\\.\\d)", LEAST = `(?:or below |or under |about |around )?${NUMBER}(?: or (?:below|lower|less|under))?`;
const GRADES = "(?:(?:both|the|any|all) )?(?:(?:estimated|numerical|photo) )?(?:grades?(?: estimates?)?|estimates?)";
const COMPANY = `(?:PSA|CGC)(?:[- ]style)?(?: (?:grade|estimate)s?)?(?: of| at)? ?${NUMBER}`, COMPANIES = `${COMPANY}(?:(?:,? (?:and|or|to) |, | ?/ ?)(?:${COMPANY}|${NUMBER}))*`;
const HELD = new RegExp(`\\b${GRADES} (are|is) (?:capped|limited|held|kept) (?:at|to|below|under) ${LEAST}`, "gi");
const LIMIT = new RegExp(`\\b(keeps?|holds?)? ?\\b${GRADES} (?:at|to) ${LEAST}`, "gi");
const ASIDE = new RegExp(`(?:,? (?:at )?(?:about|around|roughly)|,) (?:an? )?${COMPANIES}(?=[.,;!?)]|$)| \\((?:about |around |roughly )?${COMPANIES}\\)`, "gi");
const NAMED = new RegExp(`\\b(?:(?:an?|the) )?(?:(?:estimated |photo )?(?:grades?|estimates?) (?:of|around|near|about|below|under) (?:${COMPANIES}|${NUMBER}(?: from (?:either company|(?:both )?PSA (?:and|or) CGC|both(?: companies)?))?)|(?:about |around |roughly )?(?:an? )?(?:estimated )?${COMPANIES})`, "gi");
const BOTH = /\b(?:both|either) (?:(?:estimated|photo) )?(?:grade estimates?|grades?|estimates)\b/gi;
/** A real slab in the photo stays, without the company's name. */
const SLAB = /\b(?:PSA|CGC) (slab|holder|case|label)\b/gi;
/** What a sentence can't keep: a company's grade, or a score out of ten. */
const LEFT = /\b(?:PSA|CGC)\b|(?<![\d/])\b(?:10|[1-9](?:\.5)?)\/10\b(?!\/)/i;
/** A best pick's reason, as searches saved it with its grades. */
const OURS = "(?:(?:PSA|CGC) )?\\d+(?:\\.5)?(?:/10)?";
const REASONS: [RegExp, string][] = [
    [new RegExp(`,? with our photo grade ${OURS}, ([a-z ]+) versus our photo grade ${OURS}, \\1(?=\\.)`, "gi"), ""],
    [new RegExp(`Our photo grade is higher \\(${OURS} versus ${OURS}\\)(?:, but lower for (?:PSA|CGC) \\([\\d.]+ versus [\\d.]+\\))?`, "g"), "Cleaner in its photos"],
    [new RegExp(` at the same photo grade \\(${OURS}\\)`, "g"), ""],
    [new RegExp(`The same photo grade \\(${OURS}\\)`, "g"), "The same condition"],
    [new RegExp(`Our photo grade is ${OURS}, `, "g"), "Its condition is "],
    [new RegExp(`our photo grade ${OURS}, `, "gi"), ""],
];

/** A note about a card outside a slab, as our photo check or its answers wrote it, with the condition where it gave a grade.
 * The wear it describes stays word for word. */
export function conditionNote(text: string, condition?: string | null, shown = PHOTO_GRADES_SHOWN): string {
    if (shown) return text;
    const name = condition?.toLowerCase().replaceAll("-", " "), said = name ? `a ${name} condition` : "this condition";
    const plain = REASONS.reduce((words, [saved, plainly]) => words.replace(saved, plainly), text).replace(SLAB, "$1").replace(HELD, "its condition is limited").replace(LIMIT, (_, keeps?: string) => keeps ? `limit${keeps.endsWith("s") ? "s" : ""} its condition` : " its condition").replace(BOTH, "its condition").replace(ASIDE, "").replace(NAMED, said)
        .replace(/(^|[.!?]\s+)(its|a|this)(?= )/g, (_, before: string, word: string) => before + word[0]!.toUpperCase() + word.slice(1));
    if (!LEFT.test(plain)) return plain;
    const kept = plain.split(/(?<=[.!?])\s+/).filter(sentence => !LEFT.test(sentence)).join(" ");
    return kept || (name ? `${name[0]!.toUpperCase()}${name.slice(1)}, from its photos.` : "Checked from its photos.");
}

/** The closer look's result in condition words. It is saved with its numbers, a 9 or 10 being mint and an 8 near mint. */
export function mintWords<T extends Pick<MintOutcome, "title" | "summary">>(mint: T, shown = PHOTO_GRADES_SHOWN): T {
    if (shown) return mint;
    const title = mint.title.replace(/^It earned a (?:9|10)$/, "It's mint").replace(/^It stays at (?:9|10)$/, "It stays mint").replace(/^It stays at 8$/, "It stays near mint").replace(/^It stays at \S+$/, "Its condition stays the same").replace("Your grade stays", "Its condition stays");
    const summary = mint.summary.replace("That keeps it from a 9.", "That keeps it from mint.").replace(/to go for a 9 or 10/g, "to see if it's mint").replace("A 9 needs", "Mint needs");
    return { ...mint, title, summary: conditionNote(summary, null, shown) };
}
