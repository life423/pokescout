import type { CardScanResult } from "../../api.ts";
import type { CatalogChoice } from "../../../../shared/search-plan.ts";
import { sameCardNumber } from "../../../../shared/card-number.ts";
import { setsAgree } from "../../../../shared/sets.ts";
import type { ValueTarget } from "../../../../shared/market-value.ts";
import { labelGrades, conditionNames, type RawConditionFilter } from "../../../../shared/card-search.ts";
import type { WordFields } from "../../../../shared/search-words.ts";

export { conditionNames };

// A scan can supply the catalog year even when the interpreted name has none.
// Never transfer it from a different printing or replace a conflicting explicit year.
export function scanReleaseYear(card: CatalogChoice | undefined, request: Pick<SearchInput, "set" | "number"> & { year: number }) {
    if (!card || !request.set || !setsAgree(card.set, request.set) || !sameCardNumber(card.number, request.number) ||
        card.number.includes("/") !== request.number.includes("/") ||
        (request.year && card.year && request.year !== card.year)) {
        throw new Error("The catalog printing doesn’t match this scan. Check the set, number and year before searching.");
    }
    return request.year || card.year || 0;
}

/** Find supports only a subset of the grading labels Prices can read. */
export function scannedGrade(target?: ValueTarget | null) {
    if (target?.kind !== "graded" || target.grader === "SGC" || !labelGrades(target.grader).includes(target.grade)) return null;
    return { grader: target.grader, grade: target.grade };
}

// Keep the editable fallback text, but do not ask the interpreter to reconstruct
// details already read from the photo. Editing the title releases these overrides.
export function scanDetails({ reading, target }: Pick<CardScanResult, "reading" | "target">): Partial<SearchInput> {
    return { ...(reading.set && { set: reading.set }), ...(reading.number && { number: reading.number }),
        ...(reading.finish && { finish: reading.finish }), ...scannedGrade(target),
        ...(reading.firstEdition ? { edition: "first-edition" } : reading.shadowless ? { edition: "shadowless" } : {}) };
}

/** A search as its form holds it: every detail is text, and "any", "raw" or empty means not chosen. */
export type SearchInput = { name: string; number: string; set: string; finish: string; condition: string; grader: string; grade: string; edition: string; minPrice: string; maxPrice: string };
export const initialSearch: SearchInput = { name: "", number: "", set: "", finish: "any", condition: "any", grader: "raw", grade: "9", edition: "any", minPrice: "", maxPrice: "" };

/** One kind of choice. The first five are also the words that light up in the box; "type" is Buy now or Auctions. */
export type ChoiceKind = "printing" | "condition" | "edition" | "finish" | "price" | "type";
export const kindFields = { printing: ["set", "number"], condition: ["condition", "grader", "grade"], edition: ["edition"], finish: ["finish"], price: ["minPrice", "maxPrice"] } as const satisfies Record<Exclude<ChoiceKind, "type">, readonly (keyof SearchInput)[]>;

export const finishLabels = { holo: "Holo", "reverse-holo": "Reverse holo", "non-holo": "Non-holo" };
export const editionLabels: Record<string, string> = { any: "Any edition", unlimited: "Unlimited", "first-edition": "1st Edition", shadowless: "Shadowless" };

/** The details read from the words in the box, as the form writes them. */
export function fieldsFromWords({ minPrice, maxPrice, condition, grader, grade, ...rest }: WordFields): Partial<SearchInput> {
    return { ...rest, ...(minPrice != null && { minPrice: String(minPrice) }), ...(maxPrice != null && { maxPrice: String(maxPrice) }),
        // A grade and a raw condition replace each other.
        ...(grader && { grader, grade, condition: "any" }), ...(condition && { condition, grader: "raw" }) };
}

/** What each kind says once chosen, or nothing while it is open. */
export function choiceText(kind: Exclude<ChoiceKind, "type">, { set, number, condition, grader, grade, edition, finish, minPrice, maxPrice }: SearchInput): string {
    if (kind === "printing") return [set, number].filter(Boolean).join(" ");
    if (kind === "condition") return grader !== "raw" ? `${grader} ${grade}` : condition === "any" ? "" : conditionNames[condition as RawConditionFilter] ?? condition;
    if (kind === "edition") return edition === "any" ? "" : editionLabels[edition] ?? edition;
    if (kind === "finish") return finish === "any" ? "" : finishLabels[finish as keyof typeof finishLabels] ?? finish;
    return minPrice && maxPrice ? `$${minPrice} to $${maxPrice}` : minPrice ? `over $${minPrice}` : maxPrice ? `under $${maxPrice}` : "";
}
