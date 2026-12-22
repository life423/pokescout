// The HTTP deadline must finish even when a dependency does not reject on
// abort. Accepted provider work may still finish its own durable accounting;
// the race handles its eventual result/rejection without sending it twice.
export async function waitForRoute<T>(signal: AbortSignal, work: () => Promise<T>): Promise<T> {
    signal.throwIfAborted();
    let onAbort!: () => void;
    const aborted = new Promise<never>((_resolve, reject) => {
        onAbort = () => reject(signal.reason);
        signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
        const result = await Promise.race([work(), aborted]);
        signal.throwIfAborted();
        return result;
    } finally { signal.removeEventListener("abort", onAbort); }
}
