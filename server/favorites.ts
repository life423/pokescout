import path from "node:path";
import type { Element } from "domhandler";
import { DomUtils, parseDocument } from "htmlparser2";
import seed from "../client/src/popular-cards.json" with { type: "json" };
import { centralDay } from "./accounts/balance.ts";
import { writeJsonAtomic } from "./lib/atomic-json.ts";
import { DATA_DIR } from "./lib/paths.ts";
import { readDataFile } from "./storage/data-file.ts";
import { parseCardSearch } from "./search/card-search.ts";

type Favorite = (typeof seed.cards)[number];
type Snapshot = { asOf: string; cards: Favorite[]; scans: Record<string, string> };
const count = 200;
const source = seed.source;
const bundled = new Set(seed.cards.map(card => card.id));

async function ranking(get: (url: string) => Promise<Response>) {
    const sets: { name: string; cardCount: { official: number } }[] = await (await get("https://api.tcgdex.net/v2/en/sets")).json();
    const sizes = new Map(sets.map(set => [set.name, set.cardCount.official]));
    sizes.set("McDonald's Collection 2026", 15);
    function printedNumber(set: string, id: string, local: string) {
        if (id.startsWith("swshp-SWSH")) return id.slice(6);
        if (id.startsWith("swsh45sv-SV")) return `SV${local.padStart(3, "0")}/SV122`;
        const total = sizes.get(set);
        return total && !/promos?|classic collection|gallery/i.test(set) ? `${local}/${total}` : local;
    }

    function field(tile: Element, className: string) {
        const node = DomUtils.findOne(el => el.attribs.class === className, tile.children);
        if (!node) throw new Error(`Missing ${className} in the popularity chart`);
        return DomUtils.textContent(className === "tile-sub" ? node.children[0] : node).trim();
    }

    let rank = 0;
    const cards: Favorite[] = [];
    const seen = new Set();
    for (let page = 1; cards.length < count && page <= 12; page++) {
        const doc = parseDocument(await (await get(page === 1 ? source : `${source}&page=${page}`)).text());
        const tiles = DomUtils.findAll(el => el.attribs.class === "tile", doc.children);
        if (!tiles.length) throw new Error(`Missing rankings on page ${page}`);
        for (const tile of tiles) {
            if (Number(field(tile, "rank")) !== ++rank) throw new Error("Missing popularity rank");
            const src = DomUtils.findOne(el => el.name === "img", tile.children)?.attribs.src;
            const id = src?.match(/^https:\/\/cdn\.pooka\.app\/card\/en-([\w-]+)\.png\?size=small$/)?.[1];
            if (!id) throw new Error("Unexpected image in the popularity chart");
            const local = tile.attribs["data-num"];
            // The chart gives every letter-only RGB Mew the number 0. A search for 0 is ambiguous.
            if (!/^[1-9]\d*$/.test(local)) continue;
            const name = field(tile, "tile-name");
            const set = field(tile, "tile-sub").replace(/^Base$/, "Base Set");
            const number = printedNumber(set, id, local);
            parseCardSearch({ name, set, number });
            const key = JSON.stringify([name, set, number]);
            if (seen.has(key)) continue;
            seen.add(key);
            const holo = /\b(holo|illustration rare|rare rainbow|hyper rare|double rare)\b/i.test(tile.attribs["data-group"]);
            cards.push({ id, name, set, number, finish: holo ? "holo" : "any" });
            if (cards.length === count) break;
        }
    }
    if (cards.length !== count || new Set(cards.map(c => c.id)).size !== count) throw new Error("Incomplete popularity chart");
    return cards;
}

function validPng(data: Buffer) {
    return data.length < 400_000 && data.toString("hex", 0, 8) === "89504e470d0a1a0a" &&
        data.readUInt32BE(16) === 250 && data.readUInt32BE(20) >= 330 && data.readUInt32BE(20) <= 370 &&
        data.toString("ascii", data.length - 8, data.length - 4) === "IEND";
}

// The bundled set works offline on first boot. Keep only the extra thumbnails
// needed by the current ranking in one atomically published cache document.
export async function createFavorites({ directory = DATA_DIR, request = fetch, now = Date.now } = {}) {
    const file = path.join(directory, "favorites.json");
    let active: Snapshot = { asOf: seed.asOf, cards: seed.cards, scans: {} };
    try {
        const saved: Snapshot = JSON.parse(await readDataFile(file, "utf8"));
        if (saved.asOf >= seed.asOf && saved.asOf <= centralDay(now()) && saved.cards.length === count &&
            new Set(saved.cards.map(c => c.id)).size === count && saved.cards.every(card =>
                /^[\w-]+$/.test(card.id) && parseCardSearch(card) &&
                (bundled.has(card.id) || validPng(Buffer.from(saved.scans[card.id], "base64"))))) active = saved;
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") console.warn("Using bundled favorites while the ranking cache is unavailable.");
    }

    async function update(signal: AbortSignal) {
        const asOf = centralDay(now());
        if (active.asOf === asOf) return;
        const get = async (url: string) => {
            const response = await request(url, { signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), redirect: "error" });
            if (!response.ok) throw new Error("Ranking source unavailable");
            return response;
        };
        const cards = await ranking(get);
        const scans: Record<string, string> = {};
        const extra = cards.filter(c => !bundled.has(c.id));
        for (let i = 0; i < extra.length; i += 3) {
            await Promise.all(extra.slice(i, i + 3).map(async ({ id }) => {
                if (active.scans[id]) { scans[id] = active.scans[id]; return; }
                const response = await get(`https://cdn.pooka.app/card/en-${id}.png?size=small`);
                const bytes = Buffer.from(await response.arrayBuffer());
                if (!validPng(bytes)) throw new Error("Invalid favorite thumbnail");
                scans[id] = bytes.toString("base64");
            }));
        }
        signal.throwIfAborted();
        const next = { asOf, cards, scans };
        await writeJsonAtomic(file, next);
        active = next;
    }

    let pending: Promise<void> | undefined;
    const refresh = (signal: AbortSignal) => pending ??= update(signal).finally(() => { pending = undefined; });
    return {
        catalog: () => ({ asOf: active.asOf, cards: active.cards }),
        photo(id: string) {
            const image = active.scans[id];
            return typeof image === "string" ? Buffer.from(image, "base64") : null;
        },
        refresh,
        start(signal: AbortSignal) {
            const check = () => void refresh(signal).catch(() => {
                if (!signal.aborted) console.warn("Keeping the last complete favorites. Another check will run in an hour.");
            });
            check();
            const timer = setInterval(check, 60 * 60 * 1000);
            timer.unref();
            signal.addEventListener("abort", () => clearInterval(timer), { once: true });
        },
    };
}
