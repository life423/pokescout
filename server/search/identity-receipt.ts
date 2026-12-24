import { createHash } from "node:crypto";
import type { Extraction } from "./listing-review.ts";
import type { SlabStatus } from "./graded/label-read.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";
import type { ListingImage } from "./listing-images.ts";
import type { PhotoWear } from "../ebay/holder.ts";
import { normalizedPhoto } from "../../shared/listing-evidence.ts";
import { readRecentCache, writeRecentCache } from "../lib/cache.ts";
import { createKeyedLock } from "../lib/keyed-lock.ts";
import { StorageUnavailableError } from "../storage/index.ts";

/** Derived, owner-scoped receipt. Paid public responses remain in their original
 * shared cache. This record contains no requested target, quote or destination. */
export interface IdentityReceipt {
    version: 1;
    sourceFingerprint: string;
    analysisVersion: string;
    extraction: Extraction;
    slabStatus?: SlabStatus;
    holderWear?: PhotoWear;
    labelViews?: import("./graded/certificate.ts").LabelView[];
    photos: { url: string; hash: string }[];
    identityAnalysis: NonNullable<ListingReview["identityAnalysis"]>;
    identifiedCard?: CatalogChoice;
}
const locked = createKeyedLock();
const key = (source: string, version: string) => `listing-identity-receipt:v1:${createHash("sha256").update(JSON.stringify([source, version])).digest("hex")}`;
export const identityPhotoHash = (image: ListingImage) => createHash("sha256").update(image.dataUrl).digest("hex");

// Previous releases keyed these receipts by the entire prompt. Freeze both
// keys so edits to the shared raw-card instructions cannot orphan paid reads.
const legacySlabKeys = new Map([
    ["gpt-6-luna", ["684dcac4610cdeaef486760a411c3b2cde1b0443924c4acc15a1c3dded88a6e6",
        "fcc7dcf1b57c829b94b3d55db03d3d853d7c6097916e5369a6b5161fa3ec6410"]],
    ["gpt-5.4-mini", ["c70a231660731fbc1bb5bc74abf988054e40db41ad828db62379f191dd5da1e7",
        "783e0d45012802d392b616a586514eb274a01b992788dc7391d3c4aab869c92d"]],
]);
// V3 distinguishes a clearly blank edition line from a cropped or unreadable one.
export const SLAB_SCHEMA_NAME = "listing_slab_label_v3";
export function slabReceiptVersions(model: string) {
    const version = (schema: string) => createHash("sha256").update(JSON.stringify([model, schema])).digest("hex");
    return [version(SLAB_SCHEMA_NAME), version("listing_slab_label_v2"), ...(legacySlabKeys.get(model) ?? [])] as const;
}
export const identityEvidenceStrength = (analysis: ListingReview["identityAnalysis"]) =>
    ["standard", "full-photo-reasoning", "full-photo-assessment"].indexOf(analysis ?? "standard");

export async function readIdentityReceipt(source: string, version: string): Promise<IdentityReceipt | null> {
    const saved = await readRecentCache<IdentityReceipt>(key(source, version), Infinity);
    if (!saved) return null;
    if (saved.version !== 1 || saved.sourceFingerprint !== source || saved.analysisVersion !== version ||
        !Array.isArray(saved.extraction?.observations) || !Array.isArray(saved.extraction?.issues) || !Array.isArray(saved.photos) || !saved.photos.length ||
        saved.photos.some(photo => typeof photo.url !== "string" || !/^[a-f0-9]{64}$/.test(photo.hash)) ||
        saved.labelViews !== undefined && (!Array.isArray(saved.labelViews) || saved.labelViews.some(view => !view || !Number.isInteger(view.photoIndex) || !saved.photos[view.photoIndex - 1])) ||
        !["standard", "full-photo-reasoning", "full-photo-assessment"].includes(saved.identityAnalysis))
        throw new StorageUnavailableError("Saved identity evidence is invalid. Its accepted analysis was retained.");
    return saved;
}

export async function saveIdentityReceipt(receipt: IdentityReceipt): Promise<void> {
    await locked(key(receipt.sourceFingerprint, receipt.analysisVersion), async () => {
        const previous = await readIdentityReceipt(receipt.sourceFingerprint, receipt.analysisVersion);
        // An ordinary re-scope cannot replace a stronger reading of the same
        // actual bytes. Changed bytes remain eligible for a fresh reading.
        const hashes = new Map(receipt.photos.map(photo => [normalizedPhoto(photo.url), photo.hash]));
        const sameBytes = previous?.photos.every(photo => hashes.get(normalizedPhoto(photo.url)) === photo.hash);
        if (sameBytes && identityEvidenceStrength(previous?.identityAnalysis) > identityEvidenceStrength(receipt.identityAnalysis)) return;
        await writeRecentCache(key(receipt.sourceFingerprint, receipt.analysisVersion), receipt);
    });
}

/** Remap identity citations from its sampled gallery into the full gallery.
 * Reuse requires the same downloaded bytes for every originally inspected view. */
export function reuseIdentityReceipt(receipt: IdentityReceipt, images: ListingImage[]): Extraction | null {
    const current = new Map(images.map((image, index) => [normalizedPhoto(image.url), { index: index + 1, hash: identityPhotoHash(image) }]));
    const indices = receipt.photos.map(photo => {
        const found = current.get(normalizedPhoto(photo.url));
        return found?.hash === photo.hash ? found.index : null;
    });
    if (indices.some(index => index === null)) return null;
    const remap = (index: number) => indices[index - 1]!;
    if (receipt.extraction.observations.some(item => item.source === "photo" && (!item.photoIndex || !remap(item.photoIndex))) ||
        receipt.extraction.printingAssessment?.observations.some(item => item.photoIndices.some(index => !remap(index))))
        throw new StorageUnavailableError("Saved identity photo references are invalid. Its accepted analysis was retained.");
    return { ...receipt.extraction, observations: receipt.extraction.observations.map(item => ({ ...item,
        ...(item.source === "photo" && item.photoIndex !== null && { photoIndex: remap(item.photoIndex) }) })),
        ...(receipt.extraction.printingAssessment && { printingAssessment: { ...receipt.extraction.printingAssessment,
            observations: receipt.extraction.printingAssessment.observations.map(item => ({ ...item, photoIndices: item.photoIndices.map(remap) })) } }),
        conditionAssessment: undefined };
}
