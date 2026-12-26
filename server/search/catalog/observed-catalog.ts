import type { CardSearchRequest } from "../../../shared/card-search.ts";
import type { PrintingAssessment } from "../../../shared/listing-review.ts";
import { compareCardNumbers, normalizeCardNumber } from "../../../shared/card-number.ts";
import { knownExpansionName, observedSetName, setKey } from "../../../shared/sets.ts";
import { sameCatalogName } from "../../identity/catalog-name.ts";
import { resolveCatalog, type CatalogResolution } from "./catalog.ts";
import { alwaysStamped, observedBaseSetEdition, printingGateForSet } from "../listing-printing.ts";

export interface ObservedCardInput {
    /** These fields must come from agreeing, readable seller-photo observations. */
    name: string;
    number: string;
    set?: string;
    finish?: CardSearchRequest["finish"];
    edition?: CardSearchRequest["edition"];
    language?: string;
    printingAssessment?: PrintingAssessment;
    /** A seller claim cannot choose or exclude a printing established by photos. */
    sellerSet?: string;
}
export interface ObservedCatalogOptions {
    signal?: AbortSignal;
    catalog?: typeof resolveCatalog;
}
const empty = (status: CatalogResolution["status"] = "not-found"): CatalogResolution => ({ status, candidates: [], truncated: false });
const releaseSets: Partial<Record<PrintingAssessment["release"], string>> = {
    "original-base-set": "Base Set", celebrations: "Celebrations", "base-set-2": "Base Set 2", evolutions: "Evolutions",
};
function sameSet(first: string, second: string) {
    const a = knownExpansionName(first), b = knownExpansionName(second);
    if (a || b) return a === b;
    const key = (value: string) => /^(?:celebrations(?: classic collection)?|classic collection)$/.test(setKey(value)) ? "celebrations" : setKey(value);
    return key(first) === key(second);
}

/** Photo observations are free text, whereas search criteria use a closed enum.
 * An absent/unknown/unsupported edition never establishes Unlimited. Keep it
 * unresolved instead of passing model prose into user-input validation. */
export function normalizeObservedEdition(value: unknown): Exclude<NonNullable<CardSearchRequest["edition"]>, "any"> | undefined {
    if (typeof value !== "string") return undefined;
    const text = value.trim().toLowerCase().replace(/[-_]+/g, " ").replace(/\s+/g, " ");
    if (/^(?:1st|first) edition$/.test(text)) return "first-edition";
    if (/^unlimited(?: edition)?$/.test(text)) return "unlimited";
    if (text === "shadowless") return "shadowless";
    return undefined;
}

/** Resolve the photographed card independently of the user's wanted identity.
 * One bounded number/name lookup reuses the normal accounted catalog cache.
 * Seller set hints never narrow it: doing so would preserve a seller's mistake.
 * A known visual release may narrow it only after its existing printing gate
 * succeeds. Missing/ambiguous facts remain unresolved rather than guessed.
 */
export async function resolveObservedIdentity(input: ObservedCardInput, options: ObservedCatalogOptions = {}): Promise<CatalogResolution> {
    options.signal?.throwIfAborted();
    const number = normalizeCardNumber(input.number);
    if (!input.name.trim() || !number || number.number === null || input.language && input.language.trim().toLowerCase() !== "english") return empty();
    const printing = input.printingAssessment;
    const stamped = alwaysStamped(input.name, input.number), releaseSet = printing && releaseSets[printing.release];
    const supportedRelease = releaseSet && printingGateForSet(printing, releaseSet, "any", false, false, false, null, stamped)?.supported ? releaseSet : undefined;
    if (input.set && supportedRelease && !sameSet(observedSetName(input.set), supportedRelease)) return empty();
    const observedSet = input.set ? observedSetName(input.set) : supportedRelease;
    // A local ID shared by unrelated sets needs an independently observed set.
    if (number.total === null && !observedSet) return empty("ambiguous");
    const edition = normalizeObservedEdition(supportedRelease === "Base Set" && printing ? observedBaseSetEdition(printing, stamped) ?? input.edition : input.edition);
    const query = { name: input.name, number: input.number, ...(observedSet && { set: observedSet }),
        ...(input.finish && { finish: input.finish }), ...(edition && { edition }) };
    const catalog = options.catalog ?? resolveCatalog;
    let found = await catalog(query, { signal: options.signal });
    options.signal?.throwIfAborted();
    // Reprint subsets sometimes catalog only the local ID, even when the card
    // retains its original fraction. A photo-established release is required
    // before this narrower fallback; a seller label cannot authorize it.
    if (found.status === "not-found" && number.total !== null && observedSet) {
        found = await catalog({ ...query, number: input.number.trim().replace(/^#/, "").split("/")[0]!.trim() }, { signal: options.signal });
        options.signal?.throwIfAborted();
    }
    if (found.status === "unavailable" || found.status === "skipped") return found;
    let unresolvedPrinting = false;
    const candidates = found.candidates.filter(card => {
        if (!sameCatalogName(input.name, card.name) || compareCardNumbers(input.number, card.number) !== true || observedSet && !sameSet(card.set, observedSet)) return false;
        const actual = normalizeCardNumber(card.number);
        if (number.total !== null && actual?.total === null && !observedSet) return false;
        if (input.finish && input.finish !== "any" && card.finishes.length && !card.finishes.includes(input.finish)) return false;
        if (edition && card.edition && edition !== card.edition) return false;
        const gate = printingGateForSet(printing, card.set, edition ?? "any", false, false, false, null, stamped);
        if (gate?.conflict) return false;
        if (gate && !gate.supported) unresolvedPrinting = true;
        return true;
    }).map(card => ({ ...card,
        // Retain the actual printed fraction when a confirmed reprint catalog
        // uses a local subset ID; this is photo evidence, not a made-up total.
        ...(number.total !== null && normalizeCardNumber(card.number)?.total === null ? { number: input.number } : {}),
    }));
    return { status: candidates.length === 1 && !found.truncated && !unresolvedPrinting ? "matched" : candidates.length || found.truncated ? "ambiguous" : "not-found",
        candidates, truncated: found.truncated };
}
