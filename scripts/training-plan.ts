interface TrainingRow {
    source: string;
    card: string;
    side: string;
    hash: string;
}

/** Private, offline imports only. Pair IDs come from the source manifest.
 * A known back without a partner stays a separate observation. */
export function planImport<T extends TrainingRow>(rows: readonly T[], stored: readonly TrainingRow[]): T[] {
    const keys = new Map<string, string>();
    const hashes = new Map<string, string>();
    const pending: T[] = [];
    function add(row: TrainingRow) {
        if (!["pair-export", "single-export"].includes(row.source) || !/^\d{4}$/.test(row.card) ||
            !["front", "back"].includes(row.side) || !/^[0-9a-f]{64}$/.test(row.hash)) throw Error("Invalid training manifest");
        const key = [row.source, row.card, row.side].join("/");
        if (keys.has(key) && keys.get(key) !== row.hash || hashes.has(row.hash) && hashes.get(row.hash) !== key) {
            throw Error("Conflicting evidence requires review");
        }
        if (keys.has(key)) return false;
        keys.set(key, row.hash);
        hashes.set(row.hash, key);
        return true;
    }
    for (const row of stored) add(row);
    for (const row of rows) if (add(row)) pending.push(row);
    for (const row of pending) {
        const other = row.side === "front" ? "back" : "front";
        if (keys.has([row.source, row.card, other].join("/")) !== (row.source === "pair-export")) {
            throw Error("Unverified front and back pairing");
        }
    }
    return pending;
}
