import { sqlDocument, writeDocument } from "../storage/documents.ts";
import fs from "node:fs/promises";
import path from "node:path";
import { randomUUID } from "node:crypto";

// A Windows reader can briefly deny replacement. Retry the same complete
// file without removing the existing destination.
export async function replaceAtomic(temporary: string, file: string): Promise<void> {
    for (let attempt = 0; ; attempt++) {
        try { await fs.rename(temporary, file); return; }
        catch (error) {
            if (attempt >= 8 || !["EPERM", "EACCES", "EBUSY"].includes((error as NodeJS.ErrnoException).code ?? "")) throw error;
            await new Promise(resolve => setTimeout(resolve, Math.min(250, 25 * 2 ** attempt)));
        }
    }
}

// Readers see the previous complete document or the replacement, never a
// truncated write. A failed replacement leaves the previous document intact.
export async function writeJsonAtomic(file: string, value: unknown): Promise<void> { await writeFileAtomic(file, JSON.stringify(value)); }

/** The same, for a body that isn't JSON text. */
export async function writeFileAtomic(file: string, body: string | Buffer): Promise<void> {
    if (sqlDocument(file)) return writeDocument(file, Buffer.from(body));
    const temporary = `${file}.${randomUUID()}.tmp`;
    try {
        // The data directory normally exists. Avoid a directory probe on
        // every shared-volume commit, without caching its existence.
        try { await fs.writeFile(temporary, body); }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
            await fs.mkdir(path.dirname(file), { recursive: true });
            await fs.writeFile(temporary, body);
        }
        await replaceAtomic(temporary, file);
    } catch (error) {
        // A successful rename has already consumed the temporary path.
        await fs.rm(temporary, { force: true }).catch(() => {});
        throw error;
    }
}
