import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { CatalogChoice, SearchPlan } from "../../shared/search-plan.ts";
import { sameCardNumber } from "../../shared/card-number.ts";
import { COLLECTOR } from "../../shared/search-words.ts";
import { setsAgree } from "../../shared/sets.ts";
import { catalogPhotosForEdition, isTwoEditionSet } from "../../shared/catalog-photo.ts";
import { waitForRoute } from "./wait-for-route.ts";
import { oneCard } from "./catalog/card-peek.ts";
import { parseCardSearch, SearchInputError } from "./card-search.ts";
import { mentionsArtwork, planSearch } from "./interpret.ts";
import { printedName, withoutCatalogRarity } from "../identity/catalog-name.ts";
import { resolveCatalog } from "./catalog/catalog.ts";
import { withCatalogPhotoEditions } from "./catalog/catalog-photo-edition.ts";
import { referenceForChoice } from "../db/catalog-images.ts";

// Slow preparation can precede any listing audit. Only log the phase and time.
async function timed<T>(phase: "interpret" | "catalog" | "stock-photo", task: () => Promise<T>) {
    const start = performance.now();
    try { return await task(); }
    finally {
        const ms = Math.round(performance.now() - start);
        if (ms >= 1000) console.info("find-prepare-ms", { phase, ms });
    }
}

// An edition label is required to display a stock image, never to search for
// an already resolved printing. Limit this optional step independently of the
// request deadline. Do not schedule a backup read once its signal expires.
async function referencePhotos(choices: CatalogChoice[], edition: string, read: typeof withCatalogPhotoEditions,
    signal?: AbortSignal, photoDeadline?: AbortSignal) {
    const photoLimit = AbortSignal.timeout(6_000);
    const optional = AbortSignal.any([photoLimit, ...(photoDeadline ? [photoDeadline] : []), ...(signal ? [signal] : [])]);
    try {
        return await waitForRoute(optional, () => read(choices, optional, undefined, edition));
    } catch (error) {
        signal?.throwIfAborted();
        if (!optional.aborted || error !== optional.reason) throw error;
        // Some choice thumbnails still use the raw URLs directly.
        return choices.map(card => {
            if (edition === "any" || !isTwoEditionSet(card.set)) return card;
            const allowed = catalogPhotosForEdition(card, edition);
            const copy = { ...card };
            if (copy.image && !allowed.includes(copy.image)) { delete copy.image; delete copy.imageEdition; }
            if (copy.fallbackImage && !allowed.includes(copy.fallbackImage)) { delete copy.fallbackImage; delete copy.fallbackImageEdition; }
            return copy;
        });
    }
}

const allowedOptions = ["number", "set", "finish", "condition", "grader", "grade", "edition", "minPrice", "maxPrice"] as const;
function searchOptions(value: unknown = {}): Partial<CardSearchRequest> {
    if (!value || typeof value !== "object" || Array.isArray(value)) throw new SearchInputError("Check your card search options.");
    return Object.fromEntries(allowedOptions.filter(key => Object.hasOwn(value, key))
        .map(key => [key, (value as Record<string, unknown>)[key]]));
}

export function createSearchPlanner({ interpret = planSearch, catalog = resolveCatalog, photoEditions = withCatalogPhotoEditions } = {}) {
    return async (input: unknown, signal?: AbortSignal, photoDeadline?: AbortSignal): Promise<SearchPlan> => {
        if (!input || typeof input !== "object" || Array.isArray(input)) throw new SearchInputError("Enter a card to search for.");
        const body = input as { input?: unknown; defaults?: unknown; overrides?: unknown };
        if (typeof body.input !== "string" || !body.input.trim() || body.input.length > 240) throw new SearchInputError("Describe your card in 240 characters or fewer.");
        const defaults = searchOptions(body.defaults), manual = searchOptions(body.overrides);
        // A grade and its grader may come from separate edits. Validate the pair before dispatch.
        const options = parseCardSearch({ name: "Card", ...defaults, ...manual });
        // The interpreter may reject a catalog's bare "(Secret)" as a filter.
        // Keep artwork-bearing labels intact, even with a full collector fraction.
        const inputName = body.input.trim();
        const stripped = withoutCatalogRarity(inputName);
        const rarity = inputName.slice(stripped.length).trim().toLowerCase();
        // Remove only the standalone catalog token for the reader. The original
        // title still drives artwork checks, including set and fraction conflicts.
        const secretToken = /(?:^|\s)\(secret\)(?=\s|$)/gi;
        const readerName = inputName.replace(secretToken, "").trim();
        const scoped = readerName !== inputName && ((!!options.set && options.number.includes("/")) ||
            Array.from(inputName.matchAll(COLLECTOR)).some(match => match[0].includes("/")));
        const text = scoped ? readerName : inputName;
        const parsed = await timed("interpret", () => interpret(text, signal));
        signal?.throwIfAborted();
        const criteria = parseCardSearch({ ...defaults, ...parsed.criteria, year: parsed.year ?? 0, ...manual });
        // A fraction can be part of the request itself. Keep the original artwork
        // words even when the interpreter returns only the base card name.
        const typed = parsed.criteria;
        const numbered = !!(options.number || typed.number);
        // Keep existing numbered scan labels such as "(Full Art)" eligible for
        // exact confirmation. A second artwork instruction still needs a choice.
        // A typed title can continue after "(Secret)". Match that exact label
        // without stripping anything else from the interpreter's request.
        const embeddedSecret = /\(secret\)/i.test(stripped);
        const base = embeddedSecret ? inputName : rarity ? stripped : printedName(inputName);
        const label = embeddedSecret ? "(secret)" : inputName.slice(base.length).trim().toLowerCase();
        const artwork = embeddedSecret || !!rarity || mentionsArtwork(inputName) || /\(secret shining\)/i.test(inputName);
        const query = { name: criteria.name, year: parsed.year ?? undefined, set: criteria.set || undefined,
            number: criteria.number || undefined, finish: criteria.finish, edition: criteria.edition };
        let listed = await timed("catalog", () => catalog(query, { signal }));
        // "Charizard 151 199/165" is Charizard ex: people leave off the ex or V, and the set and full number still name one card.
        if (!artwork && listed.status === "not-found" && query.set && query.number?.includes("/")) {
            const fuller = await timed("catalog", () => catalog({ ...query, formOptional: true }, { signal }));
            if (fuller.status === "matched") { listed = fuller; criteria.name = printedName(fuller.candidates[0]!.name); }
        }
        signal?.throwIfAborted();
        // With any edition wanted, one card filed apart by edition is no question. Its plain record covers them all.
        // A list cut short by reprints from other sets is no doubt either, once the set and number are both given.
        const plain = !artwork && criteria.edition === "any" && (!listed.truncated || criteria.set && criteria.number) && listed.candidates.length > 1 && oneCard(listed.candidates) && listed.candidates.find(card => !card.edition);
        const found = plain ? { ...listed, status: "matched" as const, candidates: [plain], truncated: false } : listed;
        const notes = [...parsed.notes], graded = criteria.grader !== "raw";
        // Check both readings: typed fields can replace defaults, and overrides can
        // mask a different typed printing. Canonical name matching discards artwork.
        const candidate = found.candidates.length === 1 ? found.candidates[0] : undefined;
        const needsArtworkReview = artwork && (!label || mentionsArtwork(base) || /\(secret shining\)/i.test(base) ||
            !criteria.set || !criteria.number.includes("/") ||
            [typed, options].some(fields =>
                (fields.set && !setsAgree(fields.set, criteria.set)) ||
                (fields.number && (!fields.number.includes("/") || !sameCardNumber(fields.number, criteria.number)))) ||
            found.status !== "matched" || found.truncated ||
            !candidate || !setsAgree(candidate.set, criteria.set) || !candidate.number.includes("/") ||
            !sameCardNumber(candidate.number, criteria.number) ||
            (criteria.finish !== "any" && !candidate.finishes.includes(criteria.finish)) ||
            (candidate.edition && criteria.edition !== "any" && candidate.edition !== criteria.edition) ||
            candidate.name.trim().toLowerCase() !== `${criteria.name.toLowerCase()} ${label}`);
        if (needsArtworkReview) {
            if (!found.candidates.length) throw new SearchInputError(numbered
                ? "Find couldn’t confirm this artwork. Check the set and printed collector number."
                : "Add the card’s printed collector number so Find can match its artwork.");
            notes.push("Choose the printing by its artwork and collector number.");
        }
        const exactCard = !needsArtworkReview && found.status === "matched" && found.candidates.length === 1 && !found.truncated;
        const explicitAnyFinish = (manual.finish ?? defaults.finish) === "any";
        const explicitAnyEdition = (manual.edition ?? parsed.criteria.edition ?? defaults.edition) === "any";
        const setFilled = exactCard && !criteria.set;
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
        const references = found.candidates.map(c => referenceForChoice(c, criteria.edition, criteria.finish));
        const choices = await timed("stock-photo", () => referencePhotos(references, criteria.edition, photoEditions, signal, photoDeadline));
        signal?.throwIfAborted();
        return { input: needsArtworkReview ? inputName : parsed.input, criteria, year: parsed.year, source: parsed.source, requiresReview,
            ...(artwork && { artworkInput: inputName }),
            ...(needsArtworkReview && { requiresArtworkConfirmation: true as const }),
            catalogStatus: found.status, ...(found.truncated && { truncated: true }), ...(setFilled && { setFilled: true }), choices, notes };
    };
}
export const prepareCardSearch = createSearchPlanner();
