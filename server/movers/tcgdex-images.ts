import { requireLiveProvider } from "../lib/saved-provider-evidence.ts";
import type { MoverRow } from "../../shared/movers/types.ts";
import { isBackupScan } from "../../shared/backup-scan.ts";
import { backupScan, deadPictureScan, reprintScan } from "../search/catalog/backup-scans.ts";

// The backup picture for a mover: TCGdex's scan of the same card, found by set and collector
// number and confirmed by name. TCGdex is free and keyless; one run asks for the set list once
// and then one or two cards per mover. It keeps one scan per card, so on WOTC sets printed in
// more than one edition the scan is checked for its edition like any catalog photo.

const BASE = "https://api.tcgdex.net/v2/en/";
type Get = (url: string) => Promise<unknown>;
interface TcgdexSet { id: string; name: string }
export type BackupRow = Pick<MoverRow, "tcgplayerId" | "name" | "set" | "number">;
export type BackupLookup = (row: BackupRow) => Promise<string | null>;

const norm = (value: string) => value.normalize("NFKD").toLowerCase().replace(/&/g, " and ").replace(/[^a-z0-9]+/g, " ").trim();
/** "SWSH09: Brilliant Stars" -> "brilliant stars"; "SV01: Scarlet & Violet Base Set" -> "scarlet and violet base set". */
const setWords = (set: string) => norm(set.replace(/^[A-Za-z0-9 &.-]{1,8}:\s*/, ""));
/** The card's own name: no "(10)", "(Full Art)", "[Staff]" or " - 056/094" tails. */
export const nameWords = (name: string) => norm(name.replace(/\s*[([][^)\]]*[)\]]/g, " ").replace(/\s+-\s+\S+$/, ""));

export const TCGDEX_IMAGE = /^https:\/\/assets\.tcgdex\.net\/en\/[a-z0-9._-]+\/[a-z0-9._-]+\/[a-z0-9._-]+\/high\.webp$/i;

export const isBackupImage = (url: string) => TCGDEX_IMAGE.test(url) || isBackupScan(url);

/** TCGdex sets worth trying for a JustTCG set name, closest first (at most three). */
export function setCandidates(set: string, sets: TcgdexSet[]): TcgdexSet[] {
    const wanted = setWords(set);
    const bare = wanted.replace(/\b(?:base set|promos?|promo cards)$/, "").trim();
    const words = new Set(wanted.split(" "));
    // "ME: Mega Evolution Promo" -> TCGdex "mep" (MEP Black Star Promos); "SWSH: ... Promo Cards" -> "swshp".
    const era = /promo/i.test(set) ? /^([A-Za-z]{2,5})\d*\s*[:-]/.exec(set.trim())?.[1]?.toLowerCase() : undefined;
    const scored = sets.map(s => {
        const name = norm(s.name);
        const score = name === wanted ? 5 : era && s.id.toLowerCase() === era + "p" ? 4 : name === bare ? 3
            : wanted.endsWith(" " + name) || bare.endsWith(" " + name) ? 2
            : wanted.startsWith(name + " ") || name.startsWith(wanted + " ") || name.split(" ").length > 1 && name.split(" ").every(w => words.has(w)) ? 1 : 0;
        return { s, score, length: name.length };
    }).filter(x => x.score > 0);
    return scored.sort((a, b) => b.score - a.score || b.length - a.length).slice(0, 3).map(x => x.s);
}

/** Collector numbers to try: "10/62" -> ["10"], "056/094" -> ["056", "56"], "TG10/TG30" -> ["TG10"]. */
export function localIds(number: string | null): string[] {
    const first = String(number ?? "").split("/")[0]!.trim();
    // The 30th Celebration Mews are numbered R, G and B.
    if (!/^(?:[a-z]{0,4}\d{1,4}[a-z]?|[a-z])$/i.test(first)) return [];
    const unpadded = first.replace(/^([a-z]*)0+(?=\d)/i, "$1");
    return [...new Set([first, unpadded])];
}

async function tcgdexGet(url: string): Promise<unknown> {
    requireLiveProvider("TCGDEX");
    const response = await fetch(url, { headers: { Accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(8_000) });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`TCGdex answered HTTP ${response.status}`);
    return response.json();
}

/** A backup lookup for one run; `calls` counts the requests it made. */
export function tcgdexImageLookup(get: Get = tcgdexGet): BackupLookup & { calls: () => number } {
    let calls = 0;
    let sets: Promise<TcgdexSet[]> | null = null;
    const counted = (url: string) => { calls++; return get(url); };
    const lookup = async (row: BackupRow) => {
        const reprint = reprintScan(row);
        if (reprint) return reprint.large;
        const ids = localIds(row.number);
        const name = nameWords(row.name);
        if (!ids.length || !name) return null;
        sets ??= counted(BASE + "sets").then(value => Array.isArray(value)
            ? value.filter((s): s is TcgdexSet => typeof s?.id === "string" && /^[a-z0-9._-]{1,40}$/i.test(s.id) && typeof s?.name === "string")
            : Promise.reject(new Error("TCGdex returned an unexpected set list.")));
        sets.catch(() => { sets = null; });
        for (const set of setCandidates(row.set, await sets)) for (const id of ids) {
            const card = await counted(`${BASE}sets/${encodeURIComponent(set.id)}/${encodeURIComponent(id)}`) as { id?: unknown; name?: unknown; image?: unknown } | null;
            if (!card || typeof card.name !== "string") continue;
            const found = nameWords(card.name);
            if (found !== name && !name.startsWith(found + " ") && !found.startsWith(name + " ")) continue;
            const url = typeof card.image === "string" ? card.image + "/high.webp" : "";
            return TCGDEX_IMAGE.test(url) ? deadPictureScan(url)?.large ?? url : typeof card.id === "string" ? backupScan(card.id)?.large ?? null : null;
        }
        return null;
    };
    return Object.assign(lookup, { calls: () => calls });
}
