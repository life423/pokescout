import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../lib/paths.ts";
import type { ConditionCode, PhotoGradeCorrection, PhotoRole } from "../../shared/photo-grade.ts";

// Training data for Pokescout's own grader: every set of photos a user grades,
// kept as plain files under the data folder (outside the repository, never in git).
// Users are told in the terms and privacy policy that graded photos are kept.
//
// Only photos users take of their own cards are kept. eBay's API license forbids
// training on listing photos, so nothing from eBay is ever written here.
//
//   training-photos/index.ndjson                       one line per grade or correction: the small index
//   training-photos/<grade id>/01-front.jpg, 02-back.jpg, 03-close-up.jpg, ...   the photos exactly as graded
//   training-photos/<grade id>/record.json             the full AI answer and any correction

export interface TrainingRecord {
    version: 1;
    id: string;
    accountId: string;
    savedAt: string;
    model: string;
    status: string;
    photos: { file: string; role: PhotoRole }[];
    output: unknown;
    /** The grade a closer look started from. */
    closerLookOf?: string;
    correction: (PhotoGradeCorrection & { at: string }) | null;
}
export interface TrainingEntry {
    id: string; closerLookOf?: string; accountId: string; model: string; images: string[]; roles: PhotoRole[]; output: unknown;
    /** The shown result, for the index: what a training job filters on. */
    summary: { status: string; psa: number | null; cgc: number | null; condition: ConditionCode | null; card: { name: string | null; number: string | null; set: string | null } | null };
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EXTENSIONS: Record<string, string> = { jpeg: "jpg", png: "png", webp: "webp" };

export function createTrainingData({ directory = path.join(DATA_DIR, "training-photos"), now = () => new Date() } = {}) {
    const folder = (id: string) => {
        if (!ID.test(id)) throw new Error("Invalid grade id.");
        return path.join(directory, id.toLowerCase());
    };
    async function read(id: string): Promise<TrainingRecord | null> {
        try { return JSON.parse(await fs.readFile(path.join(folder(id), "record.json"), "utf8")) as TrainingRecord; }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    }
    async function write(saved: TrainingRecord) {
        const file = path.join(folder(saved.id), "record.json"), temporary = `${file}.${process.pid}.tmp`;
        await fs.writeFile(temporary, JSON.stringify(saved, null, 2));
        await fs.rename(temporary, file);
    }
    // Appends are serialized in this process so index lines never interleave.
    let queue: Promise<unknown> = Promise.resolve();
    const index = (line: Record<string, unknown>) => {
        const next = queue.then(async () => {
            await fs.mkdir(directory, { recursive: true });
            await fs.appendFile(path.join(directory, "index.ndjson"), JSON.stringify(line) + "\n");
        });
        queue = next.catch(() => {});
        return next;
    };
    return {
        /** Saves one grade: its photos as uploaded, the AI answer, and an index line. */
        async save(entry: TrainingEntry): Promise<void> {
            const target = folder(entry.id), at = now().toISOString();
            await fs.mkdir(target, { recursive: true });
            const photos: TrainingRecord["photos"] = [];
            for (const [position, image] of entry.images.entries()) {
                const match = /^data:image\/(jpeg|png|webp);base64,/i.exec(image);
                if (!match) throw new Error("Only inline photos are saved.");
                const file = `${String(position + 1).padStart(2, "0")}-${entry.roles[position]}.${EXTENSIONS[match[1].toLowerCase()]}`;
                await fs.writeFile(path.join(target, file), Buffer.from(image.slice(match[0].length), "base64"));
                photos.push({ file, role: entry.roles[position] });
            }
            await write({ version: 1, id: entry.id.toLowerCase(), accountId: entry.accountId, savedAt: at, model: entry.model,
                status: entry.summary.status, photos, output: entry.output, ...(entry.closerLookOf && { closerLookOf: entry.closerLookOf }), correction: null });
            await index({ type: "grade", id: entry.id.toLowerCase(), at, accountId: entry.accountId, model: entry.model,
                photos: photos.map(photo => photo.role), ...(entry.closerLookOf && { closerLookOf: entry.closerLookOf }), ...entry.summary });
        },
        /** Records the owner's correction. False when the grade was not saved or belongs to someone else. */
        async correct(id: string, accountId: string, correction: PhotoGradeCorrection): Promise<boolean> {
            const saved = await read(id);
            if (!saved || saved.accountId !== accountId) return false;
            const at = now().toISOString();
            await write({ ...saved, correction: { ...correction, at } });
            await index({ type: "correction", id: saved.id, at, ...correction });
            return true;
        },
        read,
        /** One of its photos, counted from 1 in the order graded. */
        async photo(saved: TrainingRecord, position: number): Promise<{ type: string; bytes: Buffer } | null> {
            const file = saved.photos[position - 1]?.file;
            if (!file) return null;
            try { return { type: path.extname(file), bytes: await fs.readFile(path.join(folder(saved.id), path.basename(file))) }; }
            catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
        },
    };
}
export type TrainingData = ReturnType<typeof createTrainingData>;
