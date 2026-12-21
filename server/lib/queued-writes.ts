/**
 * Group only work still waiting for the same lock. No timer or cached results.
 * A barrier queues immediately and prevents later writes joining a prior batch.
 * All callers wait for commit and lock release, including failed commits.
 */
export function queuedWrites<T>(limit: number) {
    type Batch = { items: T[]; done: Promise<void> };
    const pending = new Map<string, Batch>();
    function seal(key: string) { pending.delete(key); }
    function enqueue(key: string, item: T, schedule: (take: () => T[]) => Promise<void>,
        compatible?: (queued: T[]) => boolean) {
        const current = pending.get(key);
        if (current && current.items.length < limit && (!compatible || compatible(current.items))) {
            current.items.push(item);
            return current.done;
        }
        const items = [item];
        const close = () => {
            if (pending.get(key)?.items === items) seal(key);
            return items;
        };
        // schedule queues the lock synchronously, then calls take after acquisition.
        const done = schedule(close).finally(close);
        pending.set(key, { items, done });
        return done;
    }
    return { seal, enqueue };
}
