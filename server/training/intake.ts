import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { CONDITION_CODES, type ConditionCode } from "../../shared/photo-grade.ts";
import { parseFolderHints, SLAB_GRADERS, validGrade, type AutoLabel, type FolderHints, type SlabGrader } from "../../shared/training.ts";
import { detectItems, expandQuad, gridPositions, overlapShare, readingOrder, warpQuad, type Detection, type Quad, type RgbImage } from "./detect.ts";
import { decodePhoto, differenceHash, encodeJpeg, hashDistance, shrink, turnJpeg } from "./images.ts";
import { findCards, labelCrop } from "./model.ts";
import { cropId, PHOTO, type CropRecord, type SheetRecord, type TrainingStore } from "./store.ts";

// The training intake: photos in, one straightened crop per card out.
//
// For each photo: skip it if the same file was taken in before; read hint folders; find the cards with
// local image code, asking the cheap AI corner finder only when that finds none (or fewer than the photo
// is known to hold); straighten each card at full resolution with a thin margin; spot repeat shots;
// write the crops and the record; move an inbox photo to sheets\. Then label the new crops with the
// cheap model until the spending cap, reusing an earlier whole-photo label where one fits for free.

/** The long side, in pixels, that cards are found at. Crops are always cut from the full-resolution photo. */
const DETECT_SIZE = 1000;
/** Share of a card's size added around it, so every edge and corner is in the crop. */
const MARGIN = 0.04;
/** Photos this close (of 64 bits) are the same shot taken twice. */
const REPEAT_SHOT = 6;
/** Crops this close, in two repeat shots, are the same card. */
const REPEAT_CROP = 10;
/** Label calls in flight at once: a Flex answer takes a few seconds. */
const LABEL_CONCURRENCY = 6;

/** A label written for the whole photo by the earlier photo-labeling run (labels.ndjson in the training folder). */
export interface PhotoLabel {
    subject?: string; cardCount?: number; side?: string | null; holder?: string | null; shot?: string | null;
    slab?: { grader?: string | null; grade?: number | null } | null;
    card?: { name?: string | null; set?: string | null; number?: string | null; firstEdition?: boolean | null; holo?: boolean | null } | null;
    rawCondition?: { conditionClass?: string | null } | null;
}
const CLOSE_UP_SHOTS = new Set(["corner-close-up", "edge-close-up", "surface-close-up", "partial-card"]);
const NOT_CARDS = new Set(["sealed-product-or-packaging", "no-card", "other"]);
const CONDITION_CLASS: Record<string, ConditionCode> = { mint: "NM", "near-mint": "NM", "lightly-played": "LP", "moderately-played": "MP", "heavily-played": "HP", damaged: "DMG" };

/** Whether an earlier label says the photo holds no whole card to cut out: a close-up, packaging, or nothing. */
export function isCloseUp(label: PhotoLabel | undefined): boolean {
    return !!label && (CLOSE_UP_SHOTS.has(label.shot ?? "") || NOT_CARDS.has(label.subject ?? ""));
}
/** A single-card photo's earlier label, as the label of its one crop. */
export function fromPhotoLabel(label: PhotoLabel): AutoLabel | null {
    if (label.subject !== "single-card" || label.cardCount !== 1) return null;
    const slab = label.holder === "graded-slab";
    const grader = SLAB_GRADERS.includes(label.slab?.grader as SlabGrader) ? label.slab!.grader as SlabGrader : null;
    const grade = typeof label.slab?.grade === "number" && validGrade(String(label.slab.grade)) ? String(label.slab.grade) : null;
    const condition = !slab ? CONDITION_CLASS[label.rawCondition?.conditionClass ?? ""] ?? null : null;
    return {
        side: label.side === "back" ? "back" : label.side === "front" ? "front" : null, holder: slab ? "slab" : "raw",
        card: { name: label.card?.name ?? null, number: label.card?.number ?? null, set: label.card?.set ?? null,
            finish: label.card?.holo === true ? "holo" : null, firstEdition: label.card?.firstEdition ?? null },
        grader: slab ? grader : null, grade: slab ? grade : null, condition: CONDITION_CODES.includes(condition!) ? condition : null,
        wholeItem: true, source: "photo-label", model: null, costUsd: 0,
    };
}

function cropRect(image: RgbImage, left: number, top: number, width: number, height: number): RgbImage {
    const data = new Uint8Array(width * height * 3);
    for (let y = 0; y < height; y++) data.set(image.data.subarray(((top + y) * image.width + left) * 3, ((top + y) * image.width + left + width) * 3), y * width * 3);
    return { data, width, height };
}
const scaleQuad = (quad: Quad, by: number, dx = 0, dy = 0) => quad.map(point => ({ x: (point.x + dx) * by, y: (point.y + dy) * by })) as Quad;

/** Tightens each AI outline with local image code around it, where it finds a matching card; otherwise keeps the AI's. */
async function refine(image: RgbImage, rough: Detection[]): Promise<Detection[]> {
    const refined: Detection[] = [];
    for (const item of rough) {
        const xs = item.quad.map(point => point.x), ys = item.quad.map(point => point.y);
        const padX = (Math.max(...xs) - Math.min(...xs)) * 0.25, padY = (Math.max(...ys) - Math.min(...ys)) * 0.25;
        const left = Math.max(0, Math.floor(Math.min(...xs) - padX)), top = Math.max(0, Math.floor(Math.min(...ys) - padY));
        const right = Math.min(image.width, Math.ceil(Math.max(...xs) + padX)), bottom = Math.min(image.height, Math.ceil(Math.max(...ys) + padY));
        const local = right - left > 40 && bottom - top > 40 ? await detectItems(cropRect(image, left, top, right - left, bottom - top)) : [];
        const match = local.map(found => ({ found, quad: scaleQuad(found.quad, 1, left, top) }))
            .find(({ quad }) => overlapShare(quad, item.quad) > 0.8 && overlapShare(item.quad, quad) > 0.8);
        refined.push(match ? { ...item, quad: match.quad, aspect: match.found.aspect } : item);
    }
    return refined;
}

export interface IntakeOptions {
    store: TrainingStore;
    /** The folder to take photos from, relative to the training folder: "inbox" (moved to sheets\ afterwards) or another folder (left in place). */
    from: string;
    /** Ask the AI corner finder when local image code finds no card, or fewer than the photo's earlier label counts. */
    aiCorners: boolean;
    /** Label new crops with the cheap model. */
    label: boolean;
    /** Stop paid calls once this run has spent this much, in USD. */
    maxSpendUsd: number;
    /** Earlier whole-photo labels by photo path relative to the training folder ("camera/PXL_....jpg"). */
    photoLabels?: Map<string, PhotoLabel>;
    limit?: number;
    log?: (line: string) => void;
    /** For tests: the AI calls. */
    ai?: { find: typeof findCards; label: typeof labelCrop };
}
export interface IntakeReport {
    photos: number; alreadyIn: number; sheets: number; crops: number; closeUps: number; noCard: number; repeats: number;
    aiCornerCalls: number; labeled: number; labeledFree: number; unlabeled: number; spentUsd: number; stoppedAtCap: boolean; failed: { photo: string; error: string }[];
}

async function listPhotos(folder: string): Promise<string[]> {
    const found: string[] = [];
    async function walk(current: string) {
        let entries: import("node:fs").Dirent[];
        try { entries = await fs.readdir(current, { withFileTypes: true }); } catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return; throw error; }
        for (const entry of entries.sort((a, b) => a.name.localeCompare(b.name))) {
            const full = path.join(current, entry.name);
            if (entry.isDirectory()) await walk(full); else if (PHOTO.test(entry.name)) found.push(full);
        }
    }
    await walk(folder);
    return found;
}
const relative = (root: string, file: string) => path.relative(root, file).split(path.sep).join("/");

export async function runIntake(options: IntakeOptions): Promise<IntakeReport> {
    const { store } = options, { root } = store.folders, log = options.log ?? (() => {});
    const ai = options.ai ?? { find: findCards, label: labelCrop };
    const inbox = path.resolve(root, options.from) === path.resolve(store.folders.inbox);
    const report: IntakeReport = { photos: 0, alreadyIn: 0, sheets: 0, crops: 0, closeUps: 0, noCard: 0, repeats: 0, aiCornerCalls: 0,
        labeled: 0, labeledFree: 0, unlabeled: 0, spentUsd: 0, stoppedAtCap: false, failed: [] };
    const budget = createBudget(options.maxSpendUsd, report);
    const photos = (await listPhotos(path.resolve(root, options.from))).slice(0, options.limit ?? Infinity);
    const earlier = await store.sheets();
    const sheetHashes = earlier.map(sheet => ({ id: sheet.id, dhash: sheet.dhash, items: sheet.items }));

    for (const file of photos) {
        report.photos++;
        const name = relative(root, file);
        try {
            const bytes = await fs.readFile(file);
            const sha256 = createHash("sha256").update(bytes).digest("hex"), id = sha256.slice(0, 16);
            if (await store.findBySha(sha256)) {
                report.alreadyIn++;
                // The same photo dropped in again: the first copy is already kept.
                if (inbox) await fs.rm(file);
                continue;
            }
            const folders = path.relative(path.resolve(root, options.from), path.dirname(file)).split(path.sep).filter(Boolean);
            const hints: FolderHints = inbox ? parseFolderHints(folders) : {};
            const photoLabel = options.photoLabels?.get(name);
            const full = await decodePhoto(bytes);
            const { image: small, scale } = await shrink(full, DETECT_SIZE);
            const dhash = await differenceHash(small);

            let method: SheetRecord["method"] = "none", note: string | null = null, found: Detection[] = [];
            const closeUp = isCloseUp(photoLabel);
            if (closeUp) note = `Earlier label: ${photoLabel!.shot && CLOSE_UP_SHOTS.has(photoLabel!.shot) ? photoLabel!.shot : photoLabel!.subject}`;
            else {
                found = await detectItems(small);
                if (found.length) method = "local";
                const expected = photoLabel?.cardCount ?? 0;
                const hold = options.aiCorners && (found.length === 0 || found.length < expected) ? budget.reserve() : 0;
                if (hold) {
                    report.aiCornerCalls++;
                    const answer = await ai.find(small).finally(() => budget.release(hold));
                    budget.spent(answer.costUsd);
                    const extra = answer.value.filter(item => found.every(kept => overlapShare(item.quad, kept.quad) < 0.3 && overlapShare(kept.quad, item.quad) < 0.3));
                    if (extra.length) { found = readingOrder([...found, ...await refine(small, extra)]); method = method === "local" ? "local+ai" : "ai"; }
                }
                if (!found.length) note = "No whole card was found.";
            }

            // A repeat of an earlier shot (same scene, a second later): its crops point at the earlier ones.
            const repeatOf = sheetHashes.find(sheet => hashDistance(sheet.dhash, dhash) <= REPEAT_SHOT && sheet.items.length);
            const positions = gridPositions(found.map(item => item.quad));
            const items: CropRecord[] = [];
            await fs.mkdir(path.join(store.folders.crops, id), { recursive: true });
            for (const [position, item] of found.entries()) {
                const quad = expandQuad(scaleQuad(item.quad, 1 / scale), MARGIN, full);
                const crop = await warpQuad(full, quad);
                const index = position + 1, cropFile = `${String(index).padStart(2, "0")}.jpg`;
                await fs.writeFile(path.join(store.folders.crops, id, cropFile), await encodeJpeg(crop));
                const cropHash = await differenceHash(crop);
                const twin = repeatOf?.items.map(other => ({ other, distance: hashDistance(other.dhash, cropHash) }))
                    .filter(entry => entry.distance <= REPEAT_CROP).sort((a, b) => a.distance - b.distance)[0];
                if (twin) report.repeats++;
                const duplicateOf = twin ? twin.other.duplicateOf ?? cropId(repeatOf!.id, twin.other.index) : null;
                const free = found.length === 1 && photoLabel ? fromPhotoLabel(photoLabel) : null;
                items.push({ index, row: positions[position]!.row, column: positions[position]!.column, kind: item.kind,
                    quad: quad.map(point => ({ x: Math.round(point.x), y: Math.round(point.y) })) as Quad,
                    file: cropFile, width: crop.width, height: crop.height, dhash: cropHash, duplicateOf,
                    auto: free ?? (twin ? twin.other.auto : null), review: null });
                if (free) report.labeledFree++;
            }

            // The original leaves the inbox only after its crops are written; a photo from another folder stays where it is.
            let source = name;
            if (inbox) {
                let target = path.join(store.folders.sheets, ...folders, path.basename(file));
                try { await fs.access(target); target = target.replace(/(\.[^.]+)$/, `-${id.slice(0, 8)}$1`); } catch { /* free name */ }
                await fs.mkdir(path.dirname(target), { recursive: true });
                await fs.rename(file, target);
                source = relative(root, target);
            }
            const sheet: SheetRecord = { version: 1, id, sha256, source, hints, width: full.width, height: full.height, dhash,
                processedAt: new Date().toISOString(), method, closeUp, note, items };
            // A photo with no crops is still recorded, so it is never looked at again.
            await store.saveSheet(sheet, { exportNow: false });
            sheetHashes.push({ id, dhash, items });
            report.sheets++; report.crops += items.length;
            if (closeUp) report.closeUps++; else if (!items.length) report.noCard++;
            log(`${name}: ${closeUp ? "close-up, kept whole" : `${items.length} crop${items.length === 1 ? "" : "s"} (${method})`}`);
        } catch (error) {
            report.failed.push({ photo: name, error: error instanceof Error ? error.message : String(error) });
            log(`${name}: failed: ${error instanceof Error ? error.message : error}`);
        }
    }

    if (options.label) await labelPending(options, report, budget, ai.label, log);
    report.unlabeled = (await store.crops()).filter(crop => !crop.auto && !crop.review).length;
    await store.exportLabels();
    return report;
}

/** Labels every crop that has no label yet, oldest first, a few at a time, until the spending cap.
 * A repeat shot copies its original's label instead of paying again. */
async function labelPending(options: IntakeOptions, report: IntakeReport, budget: Budget, label: typeof labelCrop, log: (line: string) => void) {
    const { store } = options;
    const sheets = (await store.sheets()).sort((a, b) => a.processedAt.localeCompare(b.processedAt) || a.id.localeCompare(b.id));
    const byId = new Map((await store.crops()).map(crop => [crop.id, crop]));
    const pending = sheets.flatMap(sheet => sheet.items.filter(item => !item.auto && !item.review).map(item => ({ sheet, item })));
    const results = new Map<string, Map<number, { auto: AutoLabel; dhash?: string }>>();
    const keep = (sheetId: string, index: number, value: { auto: AutoLabel; dhash?: string }) => {
        if (!results.has(sheetId)) results.set(sheetId, new Map());
        results.get(sheetId)!.set(index, value);
    };
    let next = 0;
    async function worker() {
        while (next < pending.length) {
            const { sheet, item } = pending[next++]!;
            const original = item.duplicateOf ? byId.get(item.duplicateOf) : null;
            if (original?.auto) { keep(sheet.id, item.index, { auto: original.auto }); continue; }
            const hold = budget.reserve();
            if (!hold) return;
            const file = path.join(store.folders.crops, sheet.id, item.file);
            try {
                let answer: Awaited<ReturnType<typeof labelCrop>>;
                try { answer = await label(await decodePhoto(await fs.readFile(file))); } finally { budget.release(hold); }
                budget.spent(answer.costUsd); report.labeled++;
                const { upsideDown, ...reading } = answer.value;
                // An upside-down card is turned the right way up, so every crop reads the same way.
                let dhash: string | undefined;
                if (upsideDown) { await turnJpeg(file); dhash = await differenceHash(await decodePhoto(await fs.readFile(file))); }
                keep(sheet.id, item.index, { auto: { ...reading, costUsd: answer.costUsd }, dhash });
                log(`labeled ${cropId(sheet.id, item.index)}: ${reading.side === "back" ? "back" : reading.card.name ?? "unreadable"}${upsideDown ? " (turned upright)" : ""} ($${answer.costUsd.toFixed(5)})`);
            } catch (error) {
                log(`label ${cropId(sheet.id, item.index)} failed: ${error instanceof Error ? error.message : error}`);
            }
        }
    }
    await Promise.all(Array.from({ length: LABEL_CONCURRENCY }, worker));
    // Read each sheet fresh and merge: the review page may have saved a review meanwhile.
    for (const [sheetId, labels] of results) await store.updateSheet(sheetId, fresh => ({ ...fresh, items: fresh.items.map(item => {
        const found = labels.get(item.index);
        if (!found || item.auto) return item;
        return { ...item, auto: found.auto, ...found.dhash && { quad: [item.quad[2], item.quad[3], item.quad[0], item.quad[1]] as Quad, dhash: found.dhash } };
    }) }));
}

/** The run's spending cap. Each paid call holds a worst-case amount while it is in flight, so calls running
 * side by side can't together pass the cap; the hold is the dearest call seen so far. */
export interface Budget { /** The amount held, or 0 when the call would pass the cap. */ reserve(): number; release(hold: number): void; spent(usd: number): void }
function createBudget(capUsd: number, report: IntakeReport): Budget {
    let held = 0, dearest = 0.0005;
    return {
        reserve() {
            if (report.spentUsd + held + dearest <= capUsd) { held += dearest; return dearest; }
            report.stoppedAtCap = true;
            return 0;
        },
        release(hold) { held = Math.max(0, held - hold); },
        spent(usd) { report.spentUsd += usd; dearest = Math.max(dearest, usd); },
    };
}
