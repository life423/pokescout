import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isTwoEditionSet } from "../shared/catalog-photo.ts";
import { backupScanUrls } from "../shared/backup-scan.ts";
import { reprintKey } from "../server/search/backup-scans.ts";

// Rebuilds server/search/backup-scans.json: a picture for each English card TCGdex lists without one.
//   git clone --depth 1 https://github.com/PokemonTCG/pokemon-tcg-data <folder>
//   node --import tsx scripts/backup-scans.ts <folder>
// A card is matched by its set (below), its number and its name, and its picture must load; anything else is left without a picture.
const folder = process.argv[2];
if (!folder) throw new Error("Give the folder of the pokemon-tcg-data list.");
const API = "https://api.tcgdex.net/v2/en/sets";

/** Sets the two lists call by different ids. The others share theirs. */
const SETS: Record<string, string> = { "sm3.5": "sm35", "sm7.5": "sm75", "swsh4.5sv": "swsh45sv", "swsh12.5gg": "swsh12pt5gg", exu: "ex10", hgssp: "hsp", bog: "bp",
    "tk-ex-latia": "tk1a", "tk-ex-latio": "tk1b", "tk-ex-p": "tk2a", "tk-ex-m": "tk2b", cel25cc: "cel25c", "30th-c": "me55c",
    "2011bw": "mcd11", "2012bw": "mcd12", "2014xy": "mcd14", "2015xy": "mcd15", "2016xy": "mcd16", "2017sm": "mcd17", "2018sm": "mcd18", "2019sm": "mcd19", "2021swsh": "mcd21", "2022swsh": "mcd22" };
/** Reprint sets TCGdex numbers by checklist position, while the cards keep their first number. The name alone finds these. */
const BY_NAME = new Set(["cel25cc", "30th-c"]);
/** Looked at and left out: the scan of Champions Festival is of the German card. */
const WRONG = new Set(["smp-SM231"]);
interface Card { name: string; number: string; images: { large: string } }
const nameKey = (name: string) => name.normalize("NFKD").toLowerCase().replace(/[☆★]/g, "star").replace(/δ/g, "").replace(/&/g, "and").replace(/[^a-z0-9]+/g, "");
const numberKey = (number: string) => decodeURIComponent(number).toUpperCase().replace(/^([A-Z]*)0+(?=\d)/, "$1");
const available = new Set(readdirSync(path.join(folder, "cards/en")).map(file => file.replace(/\.json$/, "")));
const get = async (url: string) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(30_000) });
    if (!response.ok) throw new Error(`${url} answered ${response.status}`);
    return response.json();
};

const SCAN = /^https:\/\/images\.(?:pokemontcg\.io\/([a-z0-9]+\/[\w!]+)_hires\.png|scrydex\.com\/pokemon\/([a-z0-9-]+)\/large)$/;
const scanOf = (card: Card) => { const found = SCAN.exec(card.images.large); return found?.[1] ?? found?.[2]; };
const scans: Record<string, string> = {}, reprints: Record<string, string> = {}, left: string[] = [];
for (const { id } of await get(API) as { id: string }[]) {
    const set = await get(`${API}/${encodeURIComponent(id)}`) as { name: string; serie?: { id: string }; cards: { id: string; localId: string; name: string; image?: string }[] };
    const missing = set.cards.filter(card => !card.image);
    // The phone game's cards can't be bought, and a two-edition set needs a picture checked for its edition.
    if (!missing.length || set.serie?.id === "tcgp" || isTwoEditionSet(set.name)) continue;
    const other = SETS[id] ?? id, found = available.has(other) ? JSON.parse(readFileSync(path.join(folder, `cards/en/${other}.json`), "utf8")) as Card[] : [];
    if (BY_NAME.has(id)) for (const card of found) {
        const scan = scanOf(card);
        if (scan) reprints[reprintKey({ set: set.name, name: card.name, number: card.number })!] = scan;
    }
    for (const card of missing) {
        const fits = found.filter(each => nameKey(each.name) === nameKey(card.name) && (BY_NAME.has(id) || numberKey(each.number) === numberKey(card.localId)));
        const scan = fits.length === 1 && scanOf(fits[0]!);
        if (scan && !WRONG.has(card.id)) scans[card.id] = scan;
        else left.push(`${set.name} ${card.localId} ${card.name}`);
    }
}
// The list names some pictures its site doesn't have.
const loads = async (scan: string) => (await fetch(backupScanUrls(scan).small, { method: "HEAD", signal: AbortSignal.timeout(30_000) })).ok;
for (const part of [scans, reprints]) {
    const entries = Object.entries(part);
    for (let at = 0; at < entries.length; at += 20) await Promise.all(entries.slice(at, at + 20).map(async ([id, scan]) => {
        if (!await loads(scan)) { delete part[id]; left.push(id); }
    }));
}
writeFileSync(new URL("../server/search/backup-scans.json", import.meta.url), JSON.stringify({ cards: scans, reprints }, null, 1) + "\n");
console.log(`${Object.keys(scans).length} pictures and ${Object.keys(reprints).length} reprints written, ${left.length} cards still without one:\n${left.join("\n")}`);
