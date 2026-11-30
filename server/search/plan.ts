import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { SearchPlan } from "../../shared/search-plan.ts";
import { parseCardSearch, SearchInputError } from "./card-search.ts";
import { planSearch } from "./interpret.ts";
import { resolveCatalog } from "./catalog.ts";
import { withCatalogPhotoEditions } from "./catalog-photo-edition.ts";

export function createSearchPlanner({ interpret = planSearch, catalog = resolveCatalog, photoEditions = withCatalogPhotoEditions } = {}) {
    return async (input: unknown, signal?: AbortSignal): Promise<SearchPlan> => {
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new SearchInputError("Enter a card to search for.");
        const body = input as { input?: unknown; overrides?: unknown };
        if (typeof body.input !== "string" || !body.input.trim() || body.input.length > 240) throw new SearchInputError("Describe your card in 240 characters or fewer.");
        const overrides = body.overrides ?? {};
        if (!overrides || typeof overrides !== "object" || Array.isArray(overrides)) throw new SearchInputError("Check your card search options.");
        // Validate manual fields before sending anything to a paid provider.
        const allowed = ["number", "set", "finish", "condition", "grader", "grade", "edition", "minPrice", "maxPrice"] as const;
        const manual: Partial<CardSearchRequest> = {};
        for (const key of allowed) if (Object.hasOwn(overrides, key)) (manual as Record<string, unknown>)[key] = (overrides as Record<string, unknown>)[key];
        parseCardSearch({ name: "Card", ...manual });
        const parsed = await interpret(body.input.trim(), signal);
        signal?.throwIfAborted();
        const criteria = parseCardSearch({ ...parsed.criteria, year: parsed.year ?? 0, ...manual });
        const found = await catalog({ name: criteria.name, year: parsed.year ?? undefined, set: criteria.set || undefined,
            number: criteria.number || undefined, finish: criteria.finish, edition: criteria.edition }, { signal });
        signal?.throwIfAborted();
        const notes = [...parsed.notes];
        const exactCard = found.status === "matched" && found.candidates.length === 1 && !found.truncated;
        const explicitAnyFinish = Object.hasOwn(manual, "finish") && manual.finish === "any";
        const explicitAnyEdition = Object.hasOwn(manual, "edition") && manual.edition === "any";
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
        else if (found.status === "not-found") notes.push("The catalog did not resolve a printing; listing photos will be checked against your description.");
        else if (found.status === "unavailable") notes.push("The catalog is temporarily unavailable; listing identification will continue from the available photos.");
        if (found.truncated) notes.push("Only a sample of catalog matches is shown. Add a set or card number to narrow it down.");
        if (/^base set$/i.test(criteria.set) && criteria.edition === "any") notes.push("Any edition compares the included Base Set editions together. Select an edition if you want only that printing.");
        const readyToSearch = exactCard && (criteria.finish !== "any" || explicitAnyFinish);
        // Ask only when there is a concrete catalog/finish choice to make.
        // An unresolved description proceeds into photo identification; it is
        // not permission to skip analysis or a reason to add a confirmation click.
        return { input: parsed.input, criteria, year: parsed.year, source: parsed.source, requiresReview: !readyToSearch && found.candidates.length > 0,
            catalogStatus: found.status, choices: await photoEditions(found.candidates, signal), notes };
    };
}
export const prepareCardSearch = createSearchPlanner();
