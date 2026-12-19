// The free serverless database pauses when idle and takes up to about a minute to
// wake. Its first connections then fail with error 40613 ("Database ... is not
// currently available"), so database work is retried with backoff and never runs
// inside a user's request.

const TRANSIENT_NUMBERS = new Set([
    40613, // database not currently available (paused, waking, failing over)
    40197, 40501, 40540, 40143, // service busy or reconfiguring
    49918, 49919, 49920, // not enough resources right now
    10928, 10929, // resource limits reached
    4221, // read replica catching up
    4060, // cannot open database requested by the login (seen while resuming)
    233, 64, 10053, 10054, 10060, // connection dropped
]);
const TRANSIENT_CODES = new Set(["ETIMEOUT", "ESOCKET", "ECONNCLOSED", "ECONNRESET", "ECONNREFUSED", "ENOTOPEN"]);

function errorNumbers(error: unknown): number[] {
    const found: number[] = [];
    let current: unknown = error;
    for (let depth = 0; current && typeof current === "object" && depth < 5; depth += 1) {
        const value = current as { number?: unknown; info?: { number?: unknown }; originalError?: unknown; cause?: unknown };
        if (typeof value.number === "number") found.push(value.number);
        if (typeof value.info?.number === "number") found.push(value.info.number);
        current = value.originalError ?? value.cause;
    }
    return found;
}

export function isTransientDbError(error: unknown): boolean {
    if (!error || typeof error !== "object") return false;
    if (errorNumbers(error).some(number => TRANSIENT_NUMBERS.has(number))) return true;
    const message = String((error as { message?: unknown }).message ?? "");
    if (/not currently available|is paused|resuming|try again later/i.test(message)) return true;
    let current: unknown = error;
    for (let depth = 0; current && typeof current === "object" && depth < 5; depth += 1) {
        const code = (current as { code?: unknown }).code;
        if (typeof code === "string" && TRANSIENT_CODES.has(code)) return true;
        current = (current as { originalError?: unknown; cause?: unknown }).originalError ?? (current as { cause?: unknown }).cause;
    }
    return false;
}

export interface RetryOptions {
    /** Waits between attempts, in milliseconds. The default covers a full wake-up (about 2 minutes in all). */
    delaysMs?: readonly number[];
    sleep?: (ms: number) => Promise<void>;
    signal?: AbortSignal;
    onRetry?: (error: unknown, attempt: number, delayMs: number) => void;
}

export const WAKE_UP_DELAYS_MS = [2_000, 4_000, 8_000, 15_000, 30_000, 30_000, 30_000] as const;

const defaultSleep = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms).unref?.());

export async function withDbRetry<T>(run: () => Promise<T>, options: RetryOptions = {}): Promise<T> {
    const delays = options.delaysMs ?? WAKE_UP_DELAYS_MS;
    const sleep = options.sleep ?? defaultSleep;
    for (let attempt = 0; ; attempt += 1) {
        try { return await run(); }
        catch (error) {
            if (attempt >= delays.length || !isTransientDbError(error) || options.signal?.aborted) throw error;
            const delay = delays[attempt]!;
            options.onRetry?.(error, attempt + 1, delay);
            await sleep(delay);
            if (options.signal?.aborted) throw error;
        }
    }
}
