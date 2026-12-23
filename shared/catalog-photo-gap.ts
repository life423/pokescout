export type PhotoSurface = "find" | "search-choices" | "check-value" | "movers";
export type GapReason = "no-source" | "load-failed";
/** What was drawn in place of a true picture of the version. */
export type PhotoStandIn = "close-up" | "drawn-shine" | "outline";
export const photoGapBatchSize = 64;

export interface PhotoPrinting {
    catalogId?: string;
    tcgplayerId?: string;
    name: string;
    set: string;
    number: string | null;
    edition: string | null;
    finish: string | null;
}

export interface PhotoGap {
    printing: PhotoPrinting;
    where: PhotoSurface;
    reason: GapReason;
    shown?: PhotoStandIn;
}
