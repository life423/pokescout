import type { RawConditionFilter } from "../../shared/card-search.ts";
import type { WordFields } from "../../shared/search-words.ts";

/** A search as its form holds it: every detail is text, and "any", "raw" or empty means not chosen. */
export type SearchInput = { name: string; number: string; set: string; finish: string; condition: string; grader: string; grade: string; edition: string; minPrice: string; maxPrice: string };
export const initialSearch: SearchInput = { name: "", number: "", set: "", finish: "any", condition: "any", grader: "raw", grade: "9", edition: "any", minPrice: "", maxPrice: "" };

/** One kind of choice. The first five are also the words that light up in the box; "type" is Buy now or Auctions. */
export type ChoiceKind = "printing" | "condition" | "edition" | "finish" | "price" | "type";
export const kindFields = { printing: ["set", "number"], condition: ["condition", "grader", "grade"], edition: ["edition"], finish: ["finish"], price: ["minPrice", "maxPrice"] } as const satisfies Record<Exclude<ChoiceKind, "type">, readonly (keyof SearchInput)[]>;

export const conditionNames: Record<RawConditionFilter, string> = {
    any: "Any condition", "exclude-damaged": "Any but damaged", mint: "Mint", "near-mint": "Near mint",
    "mint-or-near-mint": "Mint or near mint", "lightly-played": "Lightly played",
    "moderately-played": "Moderately played", "heavily-played": "Heavily played", damaged: "Damaged",
    "lightly-played-or-better": "Lightly played or better", "moderately-played-or-better": "Moderately played or better",
};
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
