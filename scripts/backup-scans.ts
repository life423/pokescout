import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isTwoEditionSet } from "../shared/catalog-photo.ts";
import { backupScanUrls } from "../shared/backup-scan.ts";
import { reprintKey } from "../server/search/catalog/backup-scans.ts";

// Rebuilds server/search/catalog/backup-scans.json: a picture for each English card TCGdex lists without one, or with an address that has no file (DEAD).
//   git clone --depth 1 https://github.com/PokemonTCG/pokemon-tcg-data <folder>
//   node --import tsx scripts/backup-scans.ts <folder>
// A card is matched by its set (below), its number and its name, and its picture must load; anything else is left without a picture.
// A picture from Scrydex is matched by set and number only, so look at each one the script says is new.
const folder = process.argv[2];
if (!folder) throw new Error("Give the folder of the pokemon-tcg-data list.");
const API = "https://api.tcgdex.net/v2/en/sets";

/** Sets the two lists call by different ids. The others share theirs. */
const SETS: Record<string, string> = { "sm3.5": "sm35", "sm7.5": "sm75", "swsh4.5sv": "swsh45sv", "swsh12.5gg": "swsh12pt5gg", exu: "ex10", hgssp: "hsp", bog: "bp",
    "tk-ex-latia": "tk1a", "tk-ex-latio": "tk1b", "tk-ex-p": "tk2a", "tk-ex-m": "tk2b", cel25cc: "cel25c", "30th-c": "me55c",
    "2011bw": "mcd11", "2012bw": "mcd12", "2014xy": "mcd14", "2015xy": "mcd15", "2016xy": "mcd16", "2017sm": "mcd17", "2018sm": "mcd18", "2019sm": "mcd19", "2021swsh": "mcd21", "2022swsh": "mcd22" };
/** Reprint sets TCGdex numbers by checklist position, while the cards keep their first number. The name alone finds these. */
const BY_NAME = new Set(["cel25cc", "30th-c"]);
/** Sets the list leaves out, by Scrydex's id. Scrydex keeps the list and has a scan of nearly every card. The two halves of a trainer kit are "a" and "b". */
const SCRYDEX: Record<string, string> = { ...SETS, "30th": "me55", "2023sv": "mcd23", "2024sv": "mcd24", "tk-dp-m": "tk3a", "tk-dp-l": "tk3b", "tk-hs-r": "tk4a", "tk-hs-g": "tk4b", "tk-bw-z": "tk5a", "tk-bw-e": "tk5b",
    "tk-xy-sy": "tk6a", "tk-xy-n": "tk6b", "tk-xy-w": "tk7a", "tk-xy-b": "tk7b", "tk-xy-latio": "tk8a", "tk-xy-latia": "tk8b", "tk-xy-su": "tk9a", "tk-xy-p": "tk9b", "tk-sm-l": "tk10a", "tk-sm-r": "tk10b" };
/** Cards Scrydex files under another number or set. It has one Aquapolis scan of each lettered pair, and that is the "a" card. */
const FILED: Record<string, string> = { "miscp-001": "miscp-1", "mep-Museum": "mep-121", "30th-c-019": "me55c-99", "30th-c-020": "me55c-100", "30th-c-022": "me55c-106p",
    "ecard2-50a": "ecard2-50", "ecard2-74a": "ecard2-74", "ecard2-95a": "ecard2-95", "ecard2-103a": "ecard2-103",
    "xya-24a": "xy4-24a", "xya-28a": "g1-28a", "xya-54a": "xy10-54a", "xya-55a": "xy3-55a", "xya-92a": "xy6-92a", "xya-107a": "xy9-107a" };
/** Sets where the same number is another card, so only FILED counts. */
const OTHER_NUMBERS = new Set(["30th-c", "cel25cc", "ex5.5", "xya"]);
/** Looked at and left out: the scan of Champions Festival is of the German card. */
const WRONG = new Set(["smp-SM231"]);
/** Cards whose small or large TCGdex picture answers 404 (every address was asked on Dec 24, 2026). */
const DEAD = new Set(["30th-B", "30th-G", "30th-R", "dc1-1", "ex7-88", "ex14-97", "g1-19", "sm3-165", "sv03.5-163", "sv10-028", "swsh6-181", "xy10-79"]);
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
interface Missing { id: string; label: string; guess?: string }
const scans: Record<string, string> = {}, reprints: Record<string, string> = {}, left: Missing[] = [], details = new Map<string, Missing>();
for (const { id } of await get(API) as { id: string }[]) {
    const set = await get(`${API}/${encodeURIComponent(id)}`) as { name: string; serie?: { id: string }; cards: { id: string; localId: string; name: string; image?: string }[] };
    const missing = set.cards.filter(card => !card.image || DEAD.has(card.id));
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
        const guess = FILED[card.id] ?? (OTHER_NUMBERS.has(id) || WRONG.has(card.id) ? undefined : `${SCRYDEX[id] ?? id}-${numberKey(card.localId)}`);
        details.set(card.id, { id: card.id, label: `${set.name} ${card.localId} ${card.name}`, guess });
        if (scan && !WRONG.has(card.id)) scans[card.id] = scan;
        else left.push(details.get(card.id)!);
    }
}
// The list names some pictures its site doesn't have, and Scrydex answers with a blank card for one it doesn't have.
const picture = async (scan: string) => {
    const response = await fetch(backupScanUrls(scan).small, { signal: AbortSignal.timeout(30_000) });
    return response.ok ? Buffer.from(await response.arrayBuffer()) : undefined;
};
const blank = await picture("none-0");
const loads = async (scan: string) => { const found = await picture(scan); return found !== undefined && !(blank && found.equals(blank)); };
const each = async <T>(items: T[], check: (item: T) => Promise<void>) => { for (let at = 0; at < items.length; at += 20) await Promise.all(items.slice(at, at + 20).map(check)); };
for (const part of [scans, reprints]) await each(Object.entries(part), async ([id, scan]) => {
    if (!await loads(scan)) { delete part[id]; left.push(details.get(id) ?? { id, label: id }); }
});
const saved = new URL("../server/search/catalog/backup-scans.json", import.meta.url);
const before = (JSON.parse(readFileSync(saved, "utf8")) as { cards: Record<string, string> }).cards, none: string[] = [], fresh: string[] = [];
await each(left, async ({ id, label, guess }) => {
    if (!guess || !/^[a-z0-9]+-[A-Za-z0-9]+$/.test(guess) || !await loads(guess)) { none.push(label); return; }
    scans[id] = guess;
    if (before[id] !== guess) fresh.push(`${label}: ${backupScanUrls(guess).large}`);
});
const sorted = (part: Record<string, string>) => Object.fromEntries(Object.entries(part).sort(([a], [b]) => a.localeCompare(b, "en", { numeric: true })));
writeFileSync(saved, JSON.stringify({ cards: sorted(scans), reprints: sorted(reprints), dead: [...DEAD].filter(id => scans[id]) }, null, 1) + "\n");
console.log(`${Object.keys(scans).length} pictures and ${Object.keys(reprints).length} reprints written.\n${fresh.length} new ones to look at:\n${fresh.join("\n")}\n${none.length} cards still without one:\n${none.join("\n")}`);
