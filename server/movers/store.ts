import { digest, observe } from "../db/observations.ts";
import path from "node:path";
import { DATA_DIR } from "../lib/paths.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { readDataFile } from "../storage/data-file.ts";
import { listKey, MOVER_DIRECTIONS, MOVER_WINDOWS, type MoversSnapshot } from "../../shared/movers/types.ts";

// The latest good snapshot, as one JSON document. The atomic writer keeps the
// previous document whole until a replacement is complete, and a failed run
// never calls save, so the last good list stays served. With Azure SQL storage
// the same path is kept as a SQL document, so it survives container restarts.

export interface MoversStore {
    load(): Promise<MoversSnapshot | null>;
    save(snapshot: MoversSnapshot): Promise<void>;
}

export function validSnapshot(value: unknown): value is MoversSnapshot {
    const snapshot = value as MoversSnapshot | null;
    if (!snapshot || snapshot.version !== 1 || snapshot.source !== "justtcg") return false;
    if (typeof snapshot.generatedAt !== "string" || Number.isNaN(Date.parse(snapshot.generatedAt))) return false;
    if (!snapshot.lists || typeof snapshot.lists !== "object") return false;
    for (const window of MOVER_WINDOWS) for (const direction of MOVER_DIRECTIONS) {
        if (!Array.isArray(snapshot.lists[listKey(window, direction)])) return false;
    }
    return true;
}

export function createMoversStore(directory = path.join(DATA_DIR, "movers")): MoversStore {
    const file = path.join(directory, "latest.json");
    return {
        async load() {
            let body: string;
            try { body = await readDataFile(file, "utf8"); }
            catch (error) {
                if ((error as NodeJS.ErrnoException).code === "ENOENT") return null;
                throw error;
            }
            try {
                const value: unknown = JSON.parse(body);
                return validSnapshot(value) ? value : null;
            } catch { return null; }
        },
        async save(snapshot) {
            if (!validSnapshot(snapshot)) throw new Error("Refusing to save an invalid movers snapshot.");
            await writeJsonAtomic(file, snapshot);
            observe(() => ({ table: "movers_daily", key: digest(snapshot.generatedAt.slice(0, 10)), data: { ...snapshot } }));
        },
    };
}
