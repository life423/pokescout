import type { CardSearchRequest } from "./card-search.ts";

export interface CatalogChoice {
    catalogId: string;
    name: string;
    number: string;
    set: string;
    /** A missing release year stays unknown rather than copying the search text. */
    year: number | null;
    finishes: Array<"holo" | "reverse-holo" | "non-holo">;
    /** A complete catalog variant record rules out the other standard finishes. Price rows alone cannot establish this. */
    exclusiveFinish?: "holo" | "reverse-holo" | "non-holo";
    /** The HP printed on the card, where the catalog says. */
    hp?: number;
    /** Explicit catalog printing label; absent means the catalog does not establish it. */
    edition?: "unlimited" | "first-edition" | "shadowless";
    /** Catalog reference artwork, not a photo or condition assessment of an offer. */
    image?: string;
    /** A second catalog's artwork for the same card, shown if the first fails to load. */
    fallbackImage?: string;
    /** The edition each catalog photo shows, for WOTC cards printed in more than one edition. */
    imageEdition?: "first-edition" | "unlimited" | "shadowless";
    fallbackImageEdition?: "first-edition" | "unlimited" | "shadowless";
    /** Display only. Never used for listing identification, condition or price. */
    referenceImage?: { url: string; edition: NonNullable<CatalogChoice["edition"]>; finish: CatalogChoice["finishes"][number]; /** Made by us from another edition's scan, not scanned from a card of this one. */ made?: true };
    /** A picture kept on this computer, checked to show `edition`. Display only, and only for the page: never saved. */
    savedImage?: { url: string; edition: NonNullable<CatalogChoice["edition"]> };
    provider?: "PKMNPrices" | "TCGdex";
    /** Additional catalog evidence used to resolve a missing year or finish. */
    metadataSourceUrl?: string;
    sourceUrl: string;
}

export interface SearchPlan {
    /** Server-issued, account-bound, consumed once when listing retrieval begins. */
    preparationId?: string;
    input: string;
    /** Original artwork request for reinterpretation, even after an exact catalog match. */
    artworkInput?: string;
    criteria: CardSearchRequest;
    year: number | null;
    source: "local" | "ai";
    requiresReview: boolean;
    /** A displayed catalog result alone cannot satisfy this review. */
    requiresArtworkConfirmation?: true;
    catalogStatus: "skipped" | "matched" | "ambiguous" | "not-found" | "unavailable";
    choices: CatalogChoice[];
    truncated?: boolean;
    /** The set comes from the matched card. The words named none. */
    setFilled?: true;
    notes: string[];
}
