// Run manually to refresh the home page. Building or opening Pokescout never runs this.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { DomUtils, parseDocument } from "htmlparser2";

const source = "https://pooka.app/list/cards/popularity?language=en&category=popular";
const photos = new URL("../client/public/favorites/", import.meta.url);
const manifest = new URL("../client/src/popular-cards.json", import.meta.url);
const count = 200;

async function get(url) {
    const response = await fetch(url, { signal: AbortSignal.timeout(15000), redirect: "error" });
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`);
    return response;
}

// Use printed set sizes only. Promos and classic reprints have their own numbering.
const sets = await (await get("https://api.tcgdex.net/v2/en/sets")).json();
const sizes = new Map(sets.map(set => [set.name, set.cardCount.official]));
sizes.set("McDonald's Collection 2026", 15);
function printedNumber(set, id, local) {
    if (id.startsWith("swshp-SWSH")) return id.slice(6);
    if (id.startsWith("swsh45sv-SV")) return `SV${local.padStart(3, "0")}/SV122`;
    const total = sizes.get(set);
    return total && !/promos?|classic collection|gallery/i.test(set) ? `${local}/${total}` : local;
}

function field(tile, className) {
    const node = DomUtils.findOne(el => el.attribs.class === className, tile.children);
    if (!node) throw new Error(`Missing ${className} in the popularity chart`);
    return DomUtils.textContent(className === "tile-sub" ? node.children[0] : node).trim();
}

const cards = [];
const seen = new Set();
for (let page = 1; cards.length < count && page <= 12; page++) {
    const doc = parseDocument(await (await get(page === 1 ? source : `${source}&page=${page}`)).text());
    const tiles = DomUtils.findAll(el => el.attribs.class === "tile", doc.children);
    if (!tiles.length) throw new Error(`Missing rankings on page ${page}`);
    for (const tile of tiles) {
        const src = DomUtils.findOne(el => el.name === "img", tile.children)?.attribs.src;
        const id = src?.match(/^https:\/\/cdn\.pooka\.app\/card\/en-([\w-]+)\.png\?size=small$/)?.[1];
        if (!id) throw new Error("Unexpected image in the popularity chart");
        const local = tile.attribs["data-num"];
        // The chart gives every letter-only RGB Mew the number 0. A search for 0 is ambiguous.
        if (!/^[1-9]\d*$/.test(local)) continue;
        const name = field(tile, "tile-name");
        const set = field(tile, "tile-sub").replace(/^Base$/, "Base Set");
        const number = printedNumber(set, id, local);
        const key = JSON.stringify([name, set, number]);
        if (seen.has(key)) continue;
        seen.add(key);
        const holo = /\b(holo|illustration rare|rare rainbow|hyper rare|double rare)\b/i.test(tile.attribs["data-group"]);
        cards.push({ id, name, set, number, finish: holo ? "holo" : "any" });
        if (cards.length === count) break;
    }
}
if (cards.length !== count || new Set(cards.map(c => c.id)).size !== count) throw new Error("Incomplete popularity chart");

async function loadPhoto({ id }) {
    const file = new URL(id + ".png", photos);
    let data;
    try { data = await readFile(file); }
    catch (error) {
        if (error.code !== "ENOENT") throw error;
        const response = await get(`https://cdn.pooka.app/card/en-${id}.png?size=small`);
        data = Buffer.from(await response.arrayBuffer());
    }
    if (data.toString("hex", 0, 8) !== "89504e470d0a1a0a" || data.readUInt32BE(16) !== 250 ||
        data.readUInt32BE(20) < 330 || data.readUInt32BE(20) > 370) throw new Error(`Invalid thumbnail for ${id}`);
    return { file, data };
}

// Keep the working set intact on network failure. Fetch at most three scans at once.
const images = [];
for (let i = 0; i < cards.length; i += 3) images.push(...await Promise.all(cards.slice(i, i + 3).map(loadPhoto)));
await mkdir(photos, { recursive: true });
for (const { file, data } of images) await writeFile(file, data);
const rows = cards.map(card => "    " + JSON.stringify(card)).join(",\n");
await writeFile(manifest, `{\n  "source": "${source}",\n  "asOf": "${new Date().toISOString().slice(0, 10)}",\n  "cards": [\n${rows}\n  ]\n}\n`);
console.log(`Prepared ${cards.length} favorites and local scans.`);
