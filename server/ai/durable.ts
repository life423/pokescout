import fs from "node:fs/promises";
import { constants } from "node:fs";
import path from "node:path";
import { sqlDocument, withDocumentLock, readDocument, writeDocument } from "../storage/documents.ts";

// Retained spending-ledger durability behavior; never replace a ledger with a
// disposable cache or silently skip a failed flush.
export async function syncDirectory(directory: string): Promise<void> {
    const handle = await fs.open(directory, process.platform === "win32" ? constants.O_WRONLY : constants.O_RDONLY);
    try { await handle.sync(); } finally { await handle.close(); }
}

export async function appendEvidence(file: string, line: string): Promise<void> {
    if (sqlDocument(file)) return withDocumentLock(file, async () => {
        let previous: Buffer = Buffer.alloc(0);
        try { previous = await readDocument(file); }
        catch (error) { if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error; }
        await writeDocument(file, Buffer.concat([previous, Buffer.from(line)]));
    });
    try { await fs.appendFile(file, line); }
    catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.appendFile(file, line);
    }
}
