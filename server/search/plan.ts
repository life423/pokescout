import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { SearchPlan } from "../../shared/search-plan.ts";
import { parseCardSearch, SearchInputError } from "./card-search.ts";
import { planSearch } from "./interpret.ts";
import { resolveCatalog } from "./catalog.ts";
import { withCatalogPhotoEditions } from "./catalog-photo-edition.ts";

const allowedOptions = ["number", "set", "finish", "condition", "grader", "grade", "edition", "minPrice", "maxPrice"] as const;
function searchOptions(value: unknown = {}): Partial<CardSearchRequest> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new SearchInputError("Check your card search options.");
    return Object.fromEntries(allowedOptions.filter(key => Object.hasOwn(value, key))
        .map(key => [key, (value as Record<string, unknown>)[key]]));
}

export function createSearchPlanner({ interpret = planSearch, catalog = resolveCatalog, photoEditions = withCatalogPhotoEditions } = {}) {
    return async (input: unknown, signal?: AbortSignal): Promise<SearchPlan> => {
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new SearchInputError("Enter a card to search for.");
        const body = input as { input?: unknown; defaults?: unknown; overrides?: unknown };
        if (typeof body.input !== "string" || !body.input.trim() || body.input.length > 240) throw new SearchInputError("Describe your card in 240 characters or fewer.");
        const defaults = searchOptions(body.defaults), manual = searchOptions(body.overrides);
        // A grade and its grader may come from separate edits. Validate the pair before dispatch.
        parseCardSearch({ name: "Card", ...defaults, ...manual });
        const parsed = await interpret(body.input.trim(), signal);
        signal?.throwIfAborted();
        const criteria = parseCardSearch({ ...defaults, ...parsed.criteria, year: parsed.year ?? 0, ...manual });
        const found = await catalog({ name: criteria.name, year: parsed.year ?? undefined, set: criteria.set || undefined,
            number: criteria.number || undefined, finish: criteria.finish, edition: criteria.edition }, { signal });
        signal?.throwIfAborted();
        const notes = [...parsed.notes], graded = criteria.grader !== "raw";
        const exactCard = found.status === "matched" && found.candidates.length === 1 && !found.truncated;
        const explicitAnyFinish = (manual.finish ?? defaults.finish) === "any";
        const explicitAnyEdition = (manual.edition ?? parsed.criteria.edition ?? defaults.edition) === "any";
        if (exactCard) {
            const card = found.candidates[0]!;
            criteria.number ||= card.number;
            criteria.set ||= card.set;
            if (criteria.finish === "any" && !explicitAnyFinish && card.finishes.length === 1) criteria.finish = card.finishes[0]!;
            if (criteria.edition === "any" && !explicitAnyEdition && card.edition) criteria.edition = card.edition;
            const unresolvedYear = notes.indexOf("The release year needs a catalog match; it does not identify an edition.");
            if (unresolvedYear >= 0 && card.year !== null) notes.splice(unresolvedYear, 1);
            notes.push(`Set and card number checked against the ${card.provider ?? "TCGdex"} catalog.`);
            if (criteria.finish === "any" && !explicitAnyFinish) notes.push("Choose a finish to compare the same printing, or keep Any finish to browse them together.");
        } else if (found.status === "ambiguous") notes.push("More than one card fits. Choose the printing you meant below.");
        else if (graded && !(criteria.set && criteria.number)) notes.push("Add the set and card number. Graded copies are compared for one exact printing.");
        else if (found.status === "not-found") notes.push("The catalog did not resolve a printing; listing photos will be checked against your description.");
        else if (found.status === "unavailable") notes.push("The catalog is temporarily unavailable; listing identification will continue from the available photos.");
        if (found.truncated) notes.push("Only a sample of catalog matches is shown. Add a set or card number to narrow it down.");
        if (criteria.grader === "raw" && /^base set$/i.test(criteria.set) && criteria.edition === "any") notes.push("Any edition compares the included Base Set editions together. Select an edition if you want only that printing.");
        const readyToSearch = exactCard && (criteria.finish !== "any" || explicitAnyFinish);
        // Ask only when there is a concrete catalog/finish choice to make.
        // An unresolved raw description proceeds into photo identification.
        // A graded search always names one printing: pick it, or type its set
        // and number when the catalog has no match.
        const requiresReview = graded
            ? !readyToSearch && (found.candidates.length > 0 || !(criteria.set && criteria.number))
            : !readyToSearch && found.candidates.length > 0;
        return { input: parsed.input, criteria, year: parsed.year, source: parsed.source, requiresReview,
            catalogStatus: found.status, ...(found.truncated && { truncated: true }), choices: await photoEditions(found.candidates, signal, undefined, criteria.edition), notes };
    };
}
export const prepareCardSearch = createSearchPlanner();
