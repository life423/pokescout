// Lists the cards where the third blind read disagrees with the earlier rounds, and writes a
// packet with only the disputed copies, relabelled, plus every defect either read reported.
// Nothing says which read chose or reported what.
//
//   npm run answerkey:tiebreak-prep      (after the third read, before apply-judgments)
import "./offline-guard.ts";
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { loadJudgment } from "./apply-judgments.ts";
import { AUDIT_CARDS, INSPECT_ROUND3_DIR, READS_ROUND3_DIR, TIEBREAK_DIR } from "./config.ts";
import { readLabels } from "./labels.ts";
import { disputedCopies, unconfirmedVetoes } from "./settle.ts";

const labels = await readLabels();
if (!labels) throw new Error("No labels.json yet.");
await fs.mkdir(TIEBREAK_DIR, { recursive: true });
let agreed = 0, disputedCards = 0;
const vetoes: { slug: string; card: unknown; id: string; reported: string; photos: string[] }[] = [];
for (const card of AUDIT_CARDS) {
    const judgment = labels.cards[card.slug]?.collector;
    if (!judgment || judgment.settled) continue;
    const third = await loadJudgment(READS_ROUND3_DIR, INSPECT_ROUND3_DIR, card.slug);
    if (!third) continue;
    const packet = JSON.parse(await fs.readFile(path.join(INSPECT_ROUND3_DIR, card.slug, "packet.json"), "utf8")) as { card: unknown; copies: { listingId: string; delivered: number | null; photos: string[] }[] };
    for (const row of unconfirmedVetoes(judgment, third)) vetoes.push({ slug: card.slug, card: packet.card, id: row.id, reported: row.reason, photos: packet.copies.find(copy => copy.listingId === row.id)!.photos });
    const ids = disputedCopies(judgment, third);
    if (!ids.length) { agreed++; continue; }
    const key = (value: string) => createHash("sha256").update(`tiebreak:${card.slug}:${value}`).digest("hex");
    const shuffled = <T extends string>(values: T[]) => [...values].sort((a, b) => key(a).localeCompare(key(b)));
    const copies = shuffled(ids).map((id, index) => {
        const row = packet.copies.find(copy => copy.listingId === id)!;
        const reads = [judgment, third].map(read => read.copies.find(copy => copy.id === id));
        return { letter: "PQRS"[index]!, listingId: id, photos: row.photos,
            gradesGiven: shuffled([...new Set(reads.map(read => read?.band ?? "ungraded"))]), reportedDefects: shuffled([...new Set(reads.flatMap(read => read?.defects ?? []))]) };
    });
    await fs.writeFile(path.join(TIEBREAK_DIR, `${card.slug}.packet.json`), JSON.stringify({ card: packet.card, copies }, null, 2));
    // Prices sit apart so the copies are graded before anyone sees what they cost.
    await fs.writeFile(path.join(TIEBREAK_DIR, `${card.slug}.prices.json`), JSON.stringify(Object.fromEntries(copies.map(copy => [copy.letter, packet.copies.find(row => row.listingId === copy.listingId)!.delivered])), null, 2));
    disputedCards++;
    console.log(`${card.slug}: ${copies.length} copies, ${copies.reduce((sum, copy) => sum + copy.photos.length, 0)} photos`);
}
await fs.writeFile(path.join(TIEBREAK_DIR, "vetoes.packet.json"), JSON.stringify(vetoes, null, 2));
console.log(`${agreed} cards agree, ${disputedCards} need a tiebreak. ${vetoes.length} copies ruled out by one read need a second look (${vetoes.reduce((sum, row) => sum + row.photos.length, 0)} photos).`);
