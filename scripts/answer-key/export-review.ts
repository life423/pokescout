// Downloads full-size photos for one review batch and exports one PNG per flagged card.
//
//   npm run answerkey:export -- --batch 1 [--max-photos 8]
//
// Photos come from eBay's public image CDN (i.ebayimg.com), never the Browse API: no
// quota, no cost. Each photo is fetched at most once and kept in data/answer-key/photos
// with its SHA-256. PNGs go to data/answer-key/review-batch-<n>/.
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { largerListingImageUrl } from "../../server/search/listing-images.ts";
import { normalizedPhoto } from "../../shared/listing-evidence.ts";
import { ANSWER_KEY_DIR, PHOTO_DIR, argument } from "./config.ts";
import { batchCards, MAX_PHOTOS, photoManifestFile, readPhotoManifest, shownCandidates, startReviewServer, type PhotoManifest } from "./review-app.ts";
import { itemNumber, readSnapshot } from "./snapshot.ts";

const batch = Number(argument("batch", "1"));
const maxPhotos = Math.min(Number(argument("max-photos", String(MAX_PHOTOS))), 24);
if (!Number.isInteger(batch) || batch < 1) throw new Error("--batch must be 1 or more.");
const cards = await batchCards(batch);
if (!cards.length) { console.log(`Batch ${batch} has no flagged cards.`); process.exit(0); }

let requests = 0, bytes = 0, failed = 0;
const typeOf = (buffer: Buffer) => buffer[0] === 0xff && buffer[1] === 0xd8 ? "jpg" : buffer.subarray(0, 4).toString("hex") === "89504e47" ? "png" :
    buffer.subarray(8, 12).toString("ascii") === "WEBP" ? "webp" : null;
async function download(url: string): Promise<Buffer | null> {
    const host = new URL(url).hostname;
    if (host !== "i.ebayimg.com") return null;
    requests++;
    try {
        const response = await fetch(url, { signal: AbortSignal.timeout(20_000), headers: { "user-agent": "pokescout-answer-key" } });
        if (!response.ok) return null;
        const body = Buffer.from(await response.arrayBuffer());
        return body.length <= 12 * 1024 * 1024 && typeOf(body) ? body : null;
    } catch { return null; }
}

for (const { card, label } of cards) {
    const snapshot = await readSnapshot(card);
    for (const candidate of shownCandidates(label)) {
        const item = itemNumber(candidate.id), listing = snapshot?.listings[candidate.id];
        if (!listing?.photos.length) continue;
        const manifest: PhotoManifest = (await readPhotoManifest(item)) ?? { item, photos: [] };
        await fs.mkdir(path.join(PHOTO_DIR, item), { recursive: true });
        for (const photo of listing.photos.slice(0, maxPhotos)) {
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
    }
}
console.log(`Photos: ${requests} image CDN request(s), ${(bytes / 1e6).toFixed(1)} MB, ${failed} unavailable.`);

const out = path.join(ANSWER_KEY_DIR, `review-batch-${batch}`);
await fs.mkdir(out, { recursive: true });
const server = await startReviewServer(0);
const browser = await chromium.launch({ channel: "chrome" });
try {
    const page = await browser.newPage({ viewport: { width: 1800, height: 1200 }, deviceScaleFactor: 1 });
    for (const { card } of cards) {
        await page.goto(`${server.url}/?png=1&card=${encodeURIComponent(card.slug)}`);
        await page.waitForSelector("section, main:has-text('No flagged')");
        await page.waitForFunction(() => [...document.images].every(image => image.complete));
        const file = path.join(out, `${card.slug}.png`);
        await page.screenshot({ path: file, fullPage: true });
        console.log(file);
    }
} finally { await browser.close(); await server.close(); }
