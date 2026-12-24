import "dotenv/config";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { dbSettings } from "../server/db/config.ts";
import { closePool, getPool } from "../server/db/pool.ts";
import { findPhotos, openPhoto, type StoredPhoto } from "./photo-store.ts";

// Find and open the private card photos.
//   npm run photos -- charizard base set            lists matching photos
//   npm run photos -- charizard --save C:\some\folder   also downloads them, with an index.html to look through
const escape = (text: string) => text.replace(/[&<>"']/g, c => `&#${c.charCodeAt(0)};`);
export function photoPage(rows: { photo: StoredPhoto; file: string }[]) {
    const cards = rows.map(({ photo, file }) => `<figure><a href="${escape(file)}"><img loading="lazy" src="${escape(file)}" alt=""></a>
<figcaption>${escape([photo.name, photo.collection, photo.side, photo.item && `eBay ${photo.item}`].filter(Boolean).join(" · "))}<pre>${escape(photo.identity ?? "")}</pre></figcaption></figure>`);
    return `<!doctype html><meta charset="utf-8"><title>Card photos</title>
<style>body{font:14px system-ui;margin:24px;display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:20px}figure{margin:0}img{width:100%;height:320px;object-fit:contain;background:#8882}figcaption,pre{overflow-wrap:anywhere;white-space:pre-wrap;font-size:12px}</style>
${cards.join("\n")}`;
}

async function main(args: string[]) {
    const at = args.indexOf("--save");
    const folder = at < 0 ? undefined : args[at + 1];
    if (at >= 0 && !folder) throw Error("Give a folder after --save.");
    const words = (at < 0 ? args : [...args.slice(0, at), ...args.slice(at + 2)]).flatMap(word => word.split(/\s+/)).filter(Boolean);
    const settings = dbSettings();
    if (!settings) throw Error("Set POKESCOUT_SQL_SERVER first.");
    const limit = 200;
    const found = await findPhotos(await getPool(settings), words, limit);
    for (const photo of found) console.log([photo.sha.slice(0, 12), photo.collection, photo.side, photo.name, photo.item ?? "", photo.identity ?? ""].join(" | "));
    console.log(`${found.length} photo${found.length === 1 ? "" : "s"}${found.length === limit ? " (first 200; add words to narrow it)" : ""}`);
    if (!folder || !found.length) return;
    await mkdir(folder, { recursive: true });
    const saved: { photo: StoredPhoto; file: string }[] = [], done = new Set<string>();
    for (const photo of found) {
        const file = path.posix.basename(photo.path ?? "");
        if (!done.has(photo.sha)) await writeFile(path.join(folder, file), await openPhoto(photo.path, photo.sha));
        done.add(photo.sha);
        saved.push({ photo, file });
    }
    await writeFile(path.join(folder, "index.html"), photoPage(saved));
    console.log(`Saved ${done.size} files. Open ${path.join(folder, "index.html")}`);
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main(process.argv.slice(2)).catch(error => { console.error(error.message); process.exitCode = 1; }).finally(closePool);
}
