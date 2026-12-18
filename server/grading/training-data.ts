import fs from "node:fs/promises";
import path from "node:path";
import { DATA_DIR } from "../lib/paths.ts";
import type { PhotoGradeCorrection } from "../../shared/photo-grade.ts";

// Training data for Pokescout's own grader, kept as plain files under the data folder.
//
// Only photos users take of their own cards are kept, and only when they turn on the
// consent toggle for that grade. eBay's API license forbids training on listing
// photos, so nothing from eBay is ever written here.
//
// One folder per grade:
//   training-photos/<grade id>/front.jpg (and back.jpg)   the photos exactly as graded
//   training-photos/<grade id>/record.json                AI result, consent time, any correction
// A user can correct a saved grade or withdraw it, which deletes its folder.

export interface TrainingRecord {
    version: 1;
    id: string;
    accountId: string;
    consentedAt: string;
    model: string;
    photos: string[];
    output: unknown;
    correction: (PhotoGradeCorrection & { at: string }) | null;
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
    return {
        /** Saves a consented grade: its photos as uploaded and the AI result. */
        async save(entry: { id: string; accountId: string; model: string; images: string[]; output: unknown }): Promise<void> {
            const target = folder(entry.id);
            await fs.mkdir(target, { recursive: true });
            const photos: string[] = [];
            for (const [index, image] of entry.images.entries()) {
                const match = /^data:image\/(jpeg|png|webp);base64,/i.exec(image);
                if (!match) throw new Error("Only inline photos are saved.");
                const name = `${index ? "back" : "front"}.${EXTENSIONS[match[1].toLowerCase()]}`;
                await fs.writeFile(path.join(target, name), Buffer.from(image.slice(match[0].length), "base64"));
                photos.push(name);
            }
            await write({ version: 1, id: entry.id.toLowerCase(), accountId: entry.accountId, consentedAt: now().toISOString(),
                model: entry.model, photos, output: entry.output, correction: null });
        },
        /** Records the owner's correction. False when the grade was not saved or belongs to someone else. */
        async correct(id: string, accountId: string, correction: PhotoGradeCorrection): Promise<boolean> {
            const saved = await read(id);
            if (!saved || saved.accountId !== accountId) return false;
            await write({ ...saved, correction: { ...correction, at: now().toISOString() } });
            return true;
        },
        /** Deletes a saved grade and its photos. False when there was nothing of this account's to delete. */
        async withdraw(id: string, accountId: string): Promise<boolean> {
            const saved = await read(id);
            if (!saved || saved.accountId !== accountId) return false;
            await fs.rm(folder(id), { recursive: true, force: true });
            return true;
        },
        read,
    };
}
export type TrainingData = ReturnType<typeof createTrainingData>;
