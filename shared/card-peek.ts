import type { CatalogChoice } from "./search-plan.ts";
import type { PhotoEdition } from "./catalog-photo.ts";

/** One catalog card for the search box's choices, with only pictures known to be true. */
export interface CardPeek extends Pick<CatalogChoice, "catalogId" | "name" | "set" | "number" | "year" | "finishes" | "edition"> {
    /** Any picture of this card, for the parts every edition shares. Never shown whole as a chosen edition. */
    art?: { url: string; edition?: PhotoEdition };
    /** Whole pictures confirmed to show each edition, best first. A set printed once files its picture under "unlimited". */
    photos: Partial<Record<PhotoEdition, string[]>>;
    /** Our own reviewed pictures, each of one exact edition and finish. */
    scans: { edition: PhotoEdition; finish: CatalogChoice["finishes"][number]; url: string }[];
    /** The catalog record of an edition filed apart from the card itself. */
    records?: Partial<Record<PhotoEdition, string>>;
}
