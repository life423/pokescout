import { type ChildProcess, fork } from "node:child_process";
import { createHash } from "node:crypto";
import { unlimitedBaseScan } from "../../shared/catalog-photo.ts";
import { cardPeek } from "../search/catalog/card-peek.ts";
import { downloadPhoto } from "../search/catalog/catalog-photo-edition.ts";
import type { Borders } from "./card-borders.ts";
import type { readCentering } from "./centering-read.ts";

// The AI judges centering by eye, and its eye doesn't tell a 10's borders from an 8's. For the older yellow-bordered cards the
// borders can be measured instead (card-borders.ts), so a clearly off-center front never gets a top grade. A measurement only
// ever lowers a grade: on graded slabs, letting a good one cancel the AI's own centering note put more worn cards at 10 and no more real ones.
// A front that can't be measured changes nothing.

type Reading = Awaited<ReturnType<typeof readCentering>>;
type Card = { name: string | null; number: string | null; set: string | null };

/** The highest PSA grade a front this far off center can get. Two photos of one card differ by up to about 2 points, so the
 * limits sit 2.5 points past the 55/45 that PSA asks of a 10 and the 60/40 of a 9. */
export const centeringLimit = ({ leftRight, topBottom }: Pick<Borders, "leftRight" | "topBottom">): 8 | 9 | 10 => {
    const worst = Math.max(leftRight, topBottom);
    return worst > 62.5 ? 8 : worst > 57.5 ? 9 : 10;
};

/** The image code holds about 200 MB, so its process ends when no photo has come for this long. */
const IDLE_MS = 20_000;
/** A grade never waits longer than this for a measurement. */
const WAIT_MS = 15_000;

let helper: ChildProcess | undefined, idle: ReturnType<typeof setTimeout> | undefined, sequence = 0;
const pending = new Map<number, { resolve(value: Reading): void; reject(error: Error): void }>();
/** Measures in a separate process, so the server keeps answering meanwhile and gets all of the memory back afterwards. */
function measureApart(photo: Uint8Array, picture: Uint8Array): Promise<Reading> {
    clearTimeout(idle);
    if (!helper) {
        const started = helper = fork(new URL("./centering-process.mjs", import.meta.url), { serialization: "advanced", execArgv: ["--max-old-space-size=128", "--max-semi-space-size=4"] });
        const stopped = (cause: Error) => {
            if (helper !== started) return;
            helper = undefined;
            for (const task of pending.values()) task.reject(cause);
            pending.clear();
        };
        started.on("error", stopped);
        started.on("exit", (code, signal) => stopped(new Error(`The centering process stopped (${signal ?? code}).`)));
        started.on("message", (message) => {
            const { id, value, error } = message as { id: number; value: Reading; error?: string }, task = pending.get(id);
            pending.delete(id);
            if (error) task?.reject(new Error(error)); else task?.resolve(value);
            if (pending.size) return;
            started.unref();
            started.channel?.unref();
            idle = setTimeout(() => { if (helper === started) helper = undefined; started.kill(); }, IDLE_MS).unref();
        });
    }
    const id = ++sequence, active = helper;
    return new Promise((resolve, reject) => {
        active.ref();
        active.channel?.ref();
        // A stuck process would hold up every later grade, so it is ended and the next photo starts a new one.
        const stuck = setTimeout(() => active.kill("SIGKILL"), WAIT_MS).unref();
        pending.set(id, { resolve: value => { clearTimeout(stuck); resolve(value); }, reject: error => { clearTimeout(stuck); reject(error); } });
        active.send({ id, photo, picture }, error => { if (error && pending.delete(id)) { clearTimeout(stuck); reject(error); } });
    });
}

/** Clean pictures of the card, best first. Some are too small, and Base Set was printed in two layouts, so the next ones get a try. */
export async function cardPictures({ name, number, set }: Card, signal: AbortSignal, peek = cardPeek): Promise<string[]> {
    if (!name || !number || !set) return [];
    // The AI often writes a curly apostrophe, which the catalog doesn't find.
    const card = await peek({ name: name.replace(/[‘’]/g, "'"), number, set }, signal);
    return card ? [...new Set([unlimitedBaseScan(card.set, card.number), card.photos.unlimited?.[0], card.art?.url, card.photos.shadowless?.[0]].filter(url => url !== undefined))].slice(0, 3) : [];
}

const live = { pictures: cardPictures as (card: Card, signal: AbortSignal) => Promise<string[]>, download: async (url: string, signal: AbortSignal) => (await downloadPhoto(url, signal)).bytes as Uint8Array, measure: measureApart };

/** Measures the front of a card, or gives null when its borders can't be read for sure. It never throws: a grade stands without it. */
export function createCentering(overrides: Partial<typeof live> = {}, wait = WAIT_MS) {
    const deps = { ...live, ...overrides };
    // A copy is often graded twice, the second time with its close-ups. Only the numbers are kept.
    const known = new Map<string, Promise<Borders | null>>();
    async function look(front: string, card: Card, signal: AbortSignal): Promise<Borders | null> {
        const photo = Buffer.from(front.slice(front.indexOf(",") + 1), "base64"), missed: string[] = [];
        for (const url of await deps.pictures(card, signal)) {
            const picture = await deps.download(url, signal).catch(() => null);
            const found = picture ? await deps.measure(photo, picture) : "download";
            signal.throwIfAborted();
            if (typeof found !== "string") {
                console.info("centering-measured", { card, leftRight: Math.round(found.leftRight * 10) / 10, topBottom: Math.round(found.topBottom * 10) / 10 });
                return found;
            }
            missed.push(found);
        }
        console.info("centering-unread", { card, missed });
        return null;
    }
    return async (front: string, card: Card | null): Promise<Borders | null> => {
        if (!card || !front.startsWith("data:image/")) return null;
        const key = createHash("sha256").update(JSON.stringify([card.name, card.number, card.set])).update(front).digest("hex");
        let answer = known.get(key);
        if (!answer) {
            const stop = new AbortController(), { signal } = stop;
            const late = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Error("took too long")), { once: true }));
            const timer = setTimeout(() => stop.abort(), wait);
            answer = Promise.race([look(front, card, signal), late]).catch((error: unknown) => {
                known.delete(key);
                console.warn("centering-failed", { card, error: error instanceof Error ? error.message.slice(0, 200) : "unknown" });
                return null;
            }).finally(() => clearTimeout(timer));
            if (known.size >= 200) known.delete(known.keys().next().value!);
            known.set(key, answer);
        }
        return answer;
    };
}
export const measureCentering = createCentering();
