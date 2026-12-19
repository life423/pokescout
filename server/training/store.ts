import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { effectiveLabel, type AutoLabel, type FolderHints, type Review, type TrainingCrop, type TrainingSummary } from "../../shared/training.ts";
import type { ItemKind, Quad } from "./detect.ts";

// The training folder, on the owner's computer and never in any repository:
//
//   inbox\                      new photos go here, optionally in hint folders (inbox\psa-9, inbox\nm, inbox\base-set-charizard)
//   sheets\                     the original photos, moved out of the inbox untouched (same subfolders)
//   crops\<sheet id>\01.jpg     one straightened full-resolution crop per card or slab, in reading order
//   crops\<sheet id>\sheet.json where the photo came from, each crop's corners, the model's label and the owner's review
//   crops\labels.ndjson         one line per usable crop with its label: the ground truth a training job reads
//
// A sheet id is the start of the photo's SHA-256, so the same photo is never taken in twice.

export const TRAINING_DIR = process.env.POKESCOUT_TRAINING_DIR ? path.resolve(process.env.POKESCOUT_TRAINING_DIR)
    : path.join(os.homedir(), "Pictures", "Pokescout card training");

export interface CropRecord {
    index: number; row: number; column: number; kind: ItemKind;
    /** Corners in the upright original, in pixels. */
    quad: Quad;
    file: string; width: number; height: number; dhash: string;
    duplicateOf: string | null;
    auto: AutoLabel | null;
    review: Review | null;
}
export interface SheetRecord {
    version: 1;
    id: string;
    sha256: string;
    /** The original photo, relative to the training folder (sheets\... once moved out of the inbox). */
    source: string;
    hints: FolderHints;
    width: number; height: number;
    dhash: string;
    processedAt: string;
    /** How its cards were found: local image code, the AI corner finder, both, or not at all. */
    method: "local" | "ai" | "local+ai" | "none";
    /** A close-up (corner, edge, surface) or a photo with no whole card: kept as it is, with no crops. */
    closeUp: boolean;
    note: string | null;
    items: CropRecord[];
}

const SHEET_ID = /^[0-9a-f]{16}$/;
const CROP_ID = /^([0-9a-f]{16})\/(\d{2})$/;
export const cropId = (sheetId: string, index: number) => `${sheetId}/${String(index).padStart(2, "0")}`;

export function createTrainingStore(root = TRAINING_DIR) {
    const folders = { root, inbox: path.join(root, "inbox"), sheets: path.join(root, "sheets"), crops: path.join(root, "crops") };
    const sheetFile = (id: string) => {
        if (!SHEET_ID.test(id)) throw new Error("Invalid sheet id.");
        return path.join(folders.crops, id, "sheet.json");
    };
    // Every sheet record, read once and kept current by this process's own writes.
    let cache: Map<string, SheetRecord> | null = null;
    async function load(): Promise<Map<string, SheetRecord>> {
        if (cache) return cache;
        const found = new Map<string, SheetRecord>();
        let names: string[] = [];
        try { names = await fs.readdir(folders.crops); } catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        await Promise.all(names.filter(name => SHEET_ID.test(name)).map(async name => {
            try { found.set(name, JSON.parse(await fs.readFile(sheetFile(name), "utf8")) as SheetRecord); }
            catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        }));
        return cache = found;
    }
    const toCrop = (sheet: SheetRecord, item: CropRecord): TrainingCrop => ({
        id: cropId(sheet.id, item.index), sheetId: sheet.id, index: item.index, row: item.row, column: item.column, kind: item.kind,
        width: item.width, height: item.height, source: sheet.source, duplicateOf: item.duplicateOf, hints: sheet.hints, auto: item.auto, review: item.review,
    });

    // Rewritten after every change, so the ground truth file always matches the records.
    let exporting: Promise<void> = Promise.resolve();
    async function exportLabels() {
        const sheets = [...(await load()).values()].sort((a, b) => a.processedAt.localeCompare(b.processedAt) || a.id.localeCompare(b.id));
        const lines: string[] = [];
        for (const sheet of sheets) for (const item of sheet.items) {
            if (item.review?.status === "rejected") continue;
            const crop = toCrop(sheet, item);
            lines.push(JSON.stringify({ crop: `crops/${sheet.id}/${item.file}`, source: sheet.source, kind: item.kind, row: item.row, column: item.column,
                confirmed: item.review?.status === "confirmed", fromFolder: Object.keys(sheet.hints).length ? sheet.hints : undefined,
                duplicateOf: item.duplicateOf ?? undefined, wholeItem: item.review ? true : item.auto?.wholeItem ?? null, ...effectiveLabel(crop) }));
        }
        await fs.mkdir(folders.crops, { recursive: true });
        const file = path.join(folders.crops, "labels.ndjson"), temporary = `${file}.${process.pid}.tmp`;
        await fs.writeFile(temporary, lines.length ? lines.join("\n") + "\n" : "");
        await fs.rename(temporary, file);
    }
    const scheduleExport = () => { const next = exporting.then(exportLabels); exporting = next.catch(() => {}); return next; };

    const store = {
        folders,
        async sheets(): Promise<SheetRecord[]> { return [...(await load()).values()]; },
        async findBySha(sha256: string): Promise<SheetRecord | null> { return (await load()).get(sha256.slice(0, 16)) ?? null; },
        /** Saves a sheet's record once its crops are written. */
        async saveSheet(sheet: SheetRecord, { exportNow = true } = {}): Promise<void> {
            await fs.mkdir(path.dirname(sheetFile(sheet.id)), { recursive: true });
            await writeJsonAtomic(sheetFile(sheet.id), sheet);
            (await load()).set(sheet.id, sheet);
            if (exportNow) await scheduleExport();
        },
        exportLabels: scheduleExport,
        async crops(): Promise<TrainingCrop[]> {
            const sheets = [...(await load()).values()].sort((a, b) => a.processedAt.localeCompare(b.processedAt) || a.id.localeCompare(b.id));
            return sheets.flatMap(sheet => sheet.items.map(item => toCrop(sheet, item)));
        },
        /** The crop's image file, or null for an unknown id. */
        async cropFile(id: string): Promise<string | null> {
            const match = CROP_ID.exec(id);
            const sheet = match && (await load()).get(match[1]!);
            const item = sheet?.items.find(entry => entry.index === Number(match![2]));
            return item ? path.join(folders.crops, sheet!.id, item.file) : null;
        },
        /** Changes one sheet from its file as it is now, so two processes (the intake script and the review page) don't undo each other. */
        async updateSheet(id: string, change: (sheet: SheetRecord) => SheetRecord): Promise<SheetRecord | null> {
            let fresh: SheetRecord;
            try { fresh = JSON.parse(await fs.readFile(sheetFile(id), "utf8")) as SheetRecord; }
            catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
            const next = change(fresh);
            await writeJsonAtomic(sheetFile(id), next);
            (await load()).set(id, next);
            await scheduleExport();
            return next;
        },
        /** Records the owner's review of one crop (null clears it). Null for an unknown crop. */
        async review(id: string, review: Review | null): Promise<TrainingCrop | null> {
            const match = CROP_ID.exec(id);
            if (!match) return null;
            const index = Number(match[2]);
            const next = await store.updateSheet(match[1]!, sheet => ({ ...sheet, items: sheet.items.map(entry => entry.index === index ? { ...entry, review } : entry) }));
            const item = next?.items.find(entry => entry.index === index);
            return next && item ? toCrop(next, item) : null;
        },
        async summary(): Promise<TrainingSummary> {
            const sheets = [...(await load()).values()], items = sheets.flatMap(sheet => sheet.items);
            let inbox = 0;
            const count = async (folder: string): Promise<void> => {
                let entries: import("node:fs").Dirent[] = [];
                try { entries = await fs.readdir(folder, { withFileTypes: true }); } catch { return; }
                for (const entry of entries) {
                    if (entry.isDirectory()) await count(path.join(folder, entry.name));
                    else if (PHOTO.test(entry.name)) inbox++;
                }
            };
            await count(folders.inbox);
            const confirmed = items.filter(item => item.review?.status === "confirmed").length, rejected = items.filter(item => item.review?.status === "rejected").length;
            return { folder: root, crops: items.length, confirmed, rejected, toReview: items.length - confirmed - rejected, inbox,
                sheets: sheets.length, closeUps: sheets.filter(sheet => sheet.closeUp).length };
        },
        /** Forgets what was read, so the next call sees records written by another process (the intake script). */
        refresh() { cache = null; },
    };
    return store;
}
export type TrainingStore = ReturnType<typeof createTrainingStore>;
/** Phone photos sharp can read. HEIC is not among them: set the phone to save JPEG ("Most compatible"). */
export const PHOTO = /\.(jpe?g|png|webp)$/i;
