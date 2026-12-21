// Prepares blind inspection packets: for each audit card, a shortlist of copies
// with every seller photo saved locally and one contact sheet per four photos.
//
//   npm run answerkey:inspect-prep [-- --card 39-dark-slowbro-12-82] [--per-card 10]
//   npm run answerkey:inspect-prep -- --challengers 8   (second round: each card's current
//     top three hidden among a random sample of copies nobody inspected that cost no more)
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
import { AUDIT_CARDS, AUDIT_EVIDENCE_FILE, INSPECT_DIR, INSPECT_ROUND2_DIR, PHOTO_DIR, ROUND2_SAMPLE_FILE, argument, type AnswerKeyCard } from "./config.ts";
import { readLabels } from "./labels.ts";
import { photoManifestFile, readPhotoManifest, type PhotoManifest } from "./review-app.ts";
import { claimedBand, openChallengers, sampleChallengers, titleMatches } from "./shortlist.ts";
import { itemNumber, listingIdFor, readSnapshot, type SnapshotListing } from "./snapshot.ts";

const perCard = Number(argument("per-card", "10"));
const onlyCard = argument("card", "");
const challengers = Number(argument("challengers", "0"));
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
const rounds: Record<string, { open: number; sampled: number; sampledIds: string[] }> = {};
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
    let rows: SnapshotListing[];
    if (challengers) {
        const judgment = label?.collector, best = judgment?.copies.find(copy => copy.id === judgment.best);
        if (!judgment || best?.delivered == null) { console.log(`${card.slug}: no priced best copy to challenge`); continue; }
        const open = openChallengers(Object.values(snapshot.listings), card, new Set(judgment.copies.map(copy => copy.id)), best.delivered);
        const picked = sampleChallengers(open, challengers, `round2:${card.slug}`);
        rows = sampleChallengers([...judgment.top5.slice(0, 3).map(id => snapshot.listings[id]).filter(row => !!row), ...picked], Infinity, `order2:${card.slug}`);
        rounds[card.slug] = { open: open.length, sampled: picked.length, sampledIds: picked.map(row => row.id) };
    } else rows = await shortlist(card, snapshot.listings, audit, named);
    const dir = path.join(challengers ? INSPECT_ROUND2_DIR : INSPECT_DIR, card.slug);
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
// Kept outside the packet folders: it would tell an inspector which copies are challengers.
if (challengers && !onlyCard) await fs.writeFile(ROUND2_SAMPLE_FILE, JSON.stringify(rounds, null, 2));
console.log(`Photos: ${requests} image CDN request(s), ${(bytes / 1e6).toFixed(1)} MB, ${failed} unavailable.`);
