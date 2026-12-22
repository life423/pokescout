// Prepares the third blind read, for cards the first two photo rounds left open: low
// confidence, a different winner, or a different grade on a winner.
//
//   npm run answerkey:settle-prep
//
// Each packet holds the copies still in contention (photo top five, winner-rule top five and
// each round's best), reshuffled under new letters. It leaves out titles, seller conditions,
// grades and picks. The repo's own PSA/CGC rubric is written beside the packets.
// Offline: only photos already saved locally are used.
import "./offline-guard.ts";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { DUAL_GRADE_CONDITION_INSTRUCTIONS } from "../../server/search/listing-condition.ts";
import { AUDIT_CARDS, INSPECT_ROUND3_DIR, PHOTO_DIR } from "./config.ts";
import { readLabels } from "./labels.ts";
import { readPhotoManifest } from "./review-app.ts";
import { needsSettling } from "./settle.ts";
import { itemNumber } from "./snapshot.ts";

const labels = await readLabels();
if (!labels) throw new Error("No labels.json yet.");
await fs.mkdir(INSPECT_ROUND3_DIR, { recursive: true });
await fs.writeFile(path.join(INSPECT_ROUND3_DIR, "standards.md"), DUAL_GRADE_CONDITION_INSTRUCTIONS + "\n");
let copies = 0, photos = 0, cards = 0;
for (const card of AUDIT_CARDS) {
    const label = labels.cards[card.slug], judgment = label?.collector;
    // A label already settled keeps its packet, so a rerun cannot reshuffle letters under a saved read.
    if (!judgment || judgment.settled || !needsSettling(judgment)) continue;
    const ids = [...new Set([...judgment.top5, ...(label.rule?.top5 ?? []), judgment.best, judgment.rounds?.firstBest, judgment.rounds?.secondBest]
        .filter((id): id is string => !!id))];
    const key = (id: string) => createHash("sha256").update(`round3:${card.slug}:${id}`).digest("hex");
    const rows = [];
    for (const [index, id] of ids.sort((a, b) => key(a).localeCompare(key(b))).entries()) {
        const manifest = await readPhotoManifest(itemNumber(id));
        if (!manifest?.photos.length) throw new Error(`${card.slug}: no saved photos for ${id}`);
        const files = manifest.photos.map(photo => path.join(PHOTO_DIR, manifest.item, photo.file));
        rows.push({ letter: String.fromCharCode(65 + index), listingId: id, delivered: judgment.copies.find(copy => copy.id === id)?.delivered ?? null, photoCount: files.length, photos: files });
        photos += files.length;
    }
    copies += rows.length; cards++;
    const dir = path.join(INSPECT_ROUND3_DIR, card.slug);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(path.join(dir, "packet.json"), JSON.stringify({ card: { audit: card.audit, slug: card.slug, name: card.name, number: card.number, set: card.set, wanted: "English, Unlimited (no 1st Edition stamp), holo, raw" }, copies: rows }, null, 2));
    console.log(`${card.slug}: ${rows.length} copies, ${rows.reduce((sum, row) => sum + row.photoCount, 0)} photos`);
}
console.log(`${cards} cards, ${copies} copies, ${photos} photos. No network requests.`);
