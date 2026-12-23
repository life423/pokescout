export type PhotoSurface = "find" | "check-value" | "movers";
export type GapReason = "no-source" | "load-failed";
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
}
