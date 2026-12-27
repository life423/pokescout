import { readFileSync } from "node:fs";
import type { CatalogChoice } from "../../../shared/search-plan.ts";
import { backupScanUrls } from "../../../shared/backup-scan.ts";

// Written by scripts/backup-scans.ts, which matches each card by set, number and name.
const saved = JSON.parse(readFileSync(new URL("./backup-scans.json", import.meta.url), "utf8")) as Record<"cards" | "reprints", Record<string, string>> & { dead: string[] };
const scans = { cards: new Map(Object.entries(saved.cards)), reprints: new Map(Object.entries(saved.reprints)) };
const dead = new Set(saved.dead);
const urls = (scan: string | undefined) => scan ? backupScanUrls(scan) : undefined;

/** The picture of a TCGdex card that TCGdex has no picture of, or undefined when there is none either. */
export const backupScan = (tcgdexId: string) => urls(scans.cards.get(tcgdexId));

/** The working picture for an address TCGdex lists but has no file behind, such as the 30th Celebration's R, G and B Mews. */
export function deadPictureScan(url: string | undefined) {
    const [, set, number] = /^https:\/\/assets\.tcgdex\.net\/en\/[^/]+\/([^/]+)\/([^/]+)\/(?:low|high)\.webp$/.exec(url ?? "") ?? [], id = `${set}-${number}`;
    return number && dead.has(id) ? backupScan(id) : undefined;
}

interface Printed { set: string; name: string; number: string | null }
/** A card of the two Classic Collections. TCGdex numbers these by checklist position; price catalogs use the number printed on the card. */
export function reprintKey({ set, name, number }: Printed) {
    const collection = /classic collection/i.test(set) && (/\b30th\b/i.test(set) ? "30th" : /\bcelebrations\b/i.test(set) ? "25th" : null);
    const words = name.normalize("NFKD").toLowerCase().replace(/\([^)]*\)|\[[^\]]*\]|δ|(?<=\w)\s+-\s.*$/g, "").replace(/[☆★]/g, "star").replace(/&/g, "and").replace(/[^a-z0-9]+/g, "");
    return collection && words && number ? [collection, words, number.split("/")[0]!.trim().replace(/^0+(?=\d)/, "")].join("/") : undefined;
}
export const reprintScan = (card: Printed) => { const key = reprintKey(card); return key ? urls(scans.reprints.get(key)) : undefined; };
/** The local checklist keys include the name and numerator printed on all 55 Classic Collection cards. */
export function hasClassicPrinting(card: Pick<Printed, "name" | "number">, anniversary: "25" | "30") {
    const set = anniversary === "25" ? "Celebrations Classic Collection" : "30th Classic Collection";
    const key = reprintKey({ name: card.name, number: card.number, set });
    return key !== undefined && scans.reprints.has(key);
}

/** Fill in a catalog card's missing picture, or its missing backup when another catalog named the card. */
export function withBackupScan<T extends CatalogChoice>(card: T): T {
    const priced = card.provider === "PKMNPrices", field = priced ? "fallbackImage" : "image";
    const working = deadPictureScan(card[field]);
    if (working) return { ...card, [field]: working.small };
    if (card[field]) return card;
    const id = priced ? card.metadataSourceUrl?.split("/cards/")[1] : card.catalogId;
    const scan = (id ? backupScan(decodeURIComponent(id)) : undefined) ?? reprintScan(card);
    return scan ? { ...card, [field]: scan.small } : card;
}
