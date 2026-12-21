// Prepares blind inspection packets: for each audit card, a shortlist of copies
// with every seller photo saved locally and one contact sheet per four photos.
//
//   npm run answerkey:inspect-prep [-- --card 39-dark-slowbro-12-82] [--per-card 10]
//
// The packet holds only what a buyer sees on eBay (title, seller's condition,
// delivered price, photos). It never includes model grades, pipeline picks or
// earlier labels, so the inspector's judgment stays independent.
// Photos come from eBay's public image CDN (i.ebayimg.com), never the Browse API.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import sharp from "sharp";
import { largerListingImageUrl } from "../../server/search/listing-images.ts";
import { normalizedPhoto } from "../../shared/listing-evidence.ts";
import { AUDIT_CARDS, AUDIT_EVIDENCE_FILE, INSPECT_DIR, PHOTO_DIR, argument, type AnswerKeyCard } from "./config.ts";
import { readLabels } from "./labels.ts";
import { photoManifestFile, readPhotoManifest, type PhotoManifest } from "./review-app.ts";
import { itemNumber, listingIdFor, readSnapshot, type SnapshotListing } from "./snapshot.ts";

const perCard = Number(argument("per-card", "10"));
const onlyCard = argument("card", "");
const MAX_PHOTOS = 12, SHEET_WIDTH = 1600;

let requests = 0, bytes = 0, failed = 0;
const typeOf = (buffer: Buffer) => buffer[0] === 0xff && buffer[1] === 0xd8 ? "jpg" : buffer.subarray(0, 4).toString("hex") === "89504e47" ? "png" :
    buffer.subarray(8, 12).toString("ascii") === "WEBP" ? "webp" : null;
async function download(url: string): Promise<Buffer | null> {
    if (new URL(url).hostname !== "i.ebayimg.com") return null;
    requests++;
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { "user-agent": "pokescout-answer-key" } });
        if (!response.ok) return null;
        const body = Buffer.from(await response.arrayBuffer());
        return body.length <= 12 * 1024 * 1024 && typeOf(body) ? body : null;
    } catch { return null; }
}

const fold = (text: string) => text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
const EXCLUDE = /\b(1st|first)\s*ed|\bshadowless\b|\bjapanese\b|\bjapan\b|\bkorean\b|\bgerman\b|\bfrench\b|\bitalian\b|\bspanish\b|\bpsa\b|\bcgc\b|\bbgs\b|\bbeckett\b|\bgraded\b|\bproxy\b|\bcustom\b|\bfake\b|\borica\b|\blot\b|\bbundle\b|non[\s-]?holo|\breverse\b|\bjumbo\b|\bslab/;

/** True when a title plausibly names this exact card: its name, its number (or no other number of the set), no excluded words. */
export function titleMatches(title: string, card: Pick<AnswerKeyCard, "name" | "number">): boolean {
    const text = fold(title);
    const name = fold(card.name).replace(/\./g, "\\.?").replace(/\s+/g, "\\s*");
    if (!new RegExp(`\\b${name}\\b`).test(text) || EXCLUDE.test(text) || /[\u3040-\u30ff\u4e00-\u9fff]/.test(title)) return false;
    const [num, total] = card.number.split("/").map(part => Number(part));
    const fractions = [...text.matchAll(/\b0*(\d{1,3})\s*\/\s*0*(\d{2,3})\b/g)].map(match => [Number(match[1]), Number(match[2])]);
    if (fractions.some(([a, b]) => a === num && b === total)) return true;
    // Another collector number (or another set's total) means another card, such as a reprint.
    if (fractions.length) return false;
    return new RegExp(`#\\s*0*${num}\\b`).test(text) || /\bholo\b/.test(text);
}

/** The seller's own condition claim from the item specifics or title, used only to spread the shortlist across conditions. */
export function claimedBand(listing: Pick<SnapshotListing, "title" | "cardCondition">): string {
    const text = ` ${fold(`${listing.cardCondition ?? ""} ${listing.title}`)} `;
    if (/\b(dmg|damaged|poor|crease|creased|tear|tearing|torn)\b/.test(text)) return "DMG";
    if (/\b(heavily played|heavy play)\b|\bhp\b(?!\s*\d)/.test(text)) return "HP";
    if (/\b(moderately played|mp)\b/.test(text)) return "MP";
    if (/\b(lightly played|lp|excellent|ex)\b/.test(text)) return "LP";
    if (/\b(near mint|nm|mint)\b/.test(text)) return "NM";
    return "unstated";
}

interface AuditEvidence { cards: Record<string, { prefer?: string | null; candidates?: { item: string }[]; prohibited?: { item: string }[] }> }

async function shortlist(card: AnswerKeyCard, listings: Record<string, SnapshotListing>, audit: AuditEvidence | null, named: string[]): Promise<SnapshotListing[]> {
    const priced = Object.values(listings).filter(row => row.photos.length && titleMatches(row.title, card));
    const cheapest = priced.filter(row => row.delivered !== null).sort((a, b) => a.delivered! - b.delivered! || a.id.localeCompare(b.id));
    const entry = audit?.cards[String(card.audit)];
    const extra = [...new Set([entry?.prefer, ...(entry?.candidates ?? []).map(row => row.item), ...(entry?.prohibited ?? []).map(row => row.item), ...named]
        .filter((item): item is string => !!item && /^\d+$|^v1\|/.test(item)).map(item => listingIdFor(item)))];
    const chosen = new Map<string, SnapshotListing>();
    for (const id of extra) if (listings[id]?.photos.length) chosen.set(id, listings[id]);
    // The two cheapest copies the seller calls each condition, then the cheapest of the rest.
    const limit = Math.max(perCard, extra.length + 4);
    for (const band of ["NM", "LP", "MP", "HP", "unstated", "DMG"]) {
        for (const row of cheapest.filter(copy => claimedBand(copy) === band).slice(0, 2)) if (chosen.size < limit) chosen.set(row.id, row);
    }
    for (const row of cheapest) { if (chosen.size >= limit) break; chosen.set(row.id, row); }
    // Shuffle by a hash so the order hints at neither price nor source.
    const key = (row: SnapshotListing) => createHash("sha256").update(`${card.slug}:${row.id}`).digest("hex");
    return [...chosen.values()].sort((a, b) => key(a).localeCompare(key(b)));
}

async function savePhotos(listing: SnapshotListing): Promise<PhotoManifest> {
    const item = itemNumber(listing.id);
    const manifest: PhotoManifest = (await readPhotoManifest(item)) ?? { item, photos: [] };
    await fs.mkdir(path.join(PHOTO_DIR, item), { recursive: true });
    for (const photo of listing.photos.slice(0, MAX_PHOTOS)) {
        if (manifest.photos.some(row => normalizedPhoto(row.url) === normalizedPhoto(photo.url))) continue;
        const full = largerListingImageUrl(photo.url) ?? photo.url;
        const body = (await download(full)) ?? (full !== photo.url ? await download(photo.url) : null);
        if (!body) { failed++; continue; }
        const sha256 = createHash("sha256").update(body).digest("hex");
        const file = `${String(manifest.photos.length + 1).padStart(2, "0")}.${typeOf(body)}`;
        await fs.writeFile(path.join(PHOTO_DIR, item, file), body);
        bytes += body.length;
        manifest.photos.push({ url: photo.url, file, sha256, bytes: body.length, matchesSavedHash: photo.sha256 ? photo.sha256 === sha256 : null });
    }
    await fs.writeFile(photoManifestFile(item), JSON.stringify(manifest, null, 2));
    return manifest;
}

/** Two photos per row, up to four per sheet, each scaled to half the sheet width. */
async function contactSheets(files: string[], out: string): Promise<string[]> {
    const sheets: string[] = [];
    const cell = SHEET_WIDTH / 2;
    for (let start = 0; start < files.length; start += 4) {
        const group = files.slice(start, start + 4);
        const tiles = await Promise.all(group.map(async file => {
            const image = sharp(file).rotate().resize({ width: cell, height: Math.round(cell * 1.45), fit: "inside" });
            const buffer = await image.png().toBuffer();
            const meta = await sharp(buffer).metadata();
            return { buffer, width: meta.width ?? cell, height: meta.height ?? cell };
        }));
        const rows = Math.ceil(tiles.length / 2);
        const rowHeights = Array.from({ length: rows }, (_, row) => Math.max(...tiles.slice(row * 2, row * 2 + 2).map(tile => tile.height)));
        const composite = tiles.map((tile, index) => ({
            input: tile.buffer,
            left: (index % 2) * cell + Math.floor((cell - tile.width) / 2),
            top: rowHeights.slice(0, Math.floor(index / 2)).reduce((sum, height) => sum + height, 0),
        }));
        const file = `${out}-${String(start / 4 + 1)}.jpg`;
        await sharp({ create: { width: SHEET_WIDTH, height: rowHeights.reduce((a, b) => a + b, 0), channels: 3, background: "#ffffff" } })
            .composite(composite).jpeg({ quality: 88 }).toFile(file);
        sheets.push(file);
    }
    return sheets;
}

const audit = await fs.readFile(AUDIT_EVIDENCE_FILE, "utf8").then(text => JSON.parse(text) as AuditEvidence).catch(() => null);
const labels = await readLabels();
const cards = AUDIT_CARDS.filter(card => !onlyCard || card.slug === onlyCard);
for (const card of cards) {
    const snapshot = await readSnapshot(card);
    if (!snapshot) { console.log(`${card.slug}: no snapshot`); continue; }
    const label = labels?.cards[card.slug];
    // Earlier labels and the pipeline's saved recommendations join the shortlist so they get
    // inspected, but the packet never says which copies they are (the order is shuffled).
    const recommended = snapshot.runs.flatMap(run => run.recordedOutcome?.recommendations.map(row => row.listingId) ?? []);
    const named = [...(label ? [label.best, ...label.ties, ...label.prohibited.map(row => row.id)] : []), ...recommended]
        .filter((id): id is string => !!id);
    const rows = await shortlist(card, snapshot.listings, audit, named);
    const dir = path.join(INSPECT_DIR, card.slug);
    await fs.rm(dir, { recursive: true, force: true });
    await fs.mkdir(dir, { recursive: true });
    const copies = [];
    for (const [index, listing] of rows.entries()) {
        const letter = String.fromCharCode(65 + index);
        const manifest = await savePhotos(listing);
        const files = manifest.photos.map(photo => path.join(PHOTO_DIR, manifest.item, photo.file));
        const sheets = files.length ? await contactSheets(files, path.join(dir, letter)) : [];
        copies.push({
            letter,
            listingId: listing.id,
            title: listing.title,
            sellerCondition: [listing.condition, listing.cardCondition].filter(Boolean).join(" / ") || null,
            delivered: listing.delivered,
            shippingQuoted: listing.delivered !== null,
            photoCount: files.length,
            photos: files,
            sheets,
        });
    }
    await fs.writeFile(path.join(dir, "packet.json"), JSON.stringify({ card: { audit: card.audit, slug: card.slug, name: card.name, number: card.number, set: card.set, wanted: "English, Unlimited (no 1st Edition stamp), holo, raw" }, copies }, null, 2));
    console.log(`${card.slug}: ${copies.length} copies, ${copies.reduce((sum, copy) => sum + copy.photoCount, 0)} photos`);
}
console.log(`Photos: ${requests} image CDN request(s), ${(bytes / 1e6).toFixed(1)} MB, ${failed} unavailable.`);
