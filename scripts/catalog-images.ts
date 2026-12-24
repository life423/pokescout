import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { setTimeout } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import sql from "mssql";
import sharp from "sharp";
import { reviewedSource, reviewQueue } from "./catalog-candidates.ts";
import { dbSettings } from "../server/db/config.ts";
import { getPool, closePool } from "../server/db/pool.ts";
import { validFront, type CatalogFront } from "../server/db/catalog-images.ts";
import { decodePhoto, shrink } from "../server/training/images.ts";
import { detectItems, warpQuad, type Quad } from "../server/training/detect.ts";

// Operator-only, outside the web app. A reviewed local front, never a URL.
// queue lists metadata-only candidates. For reviewed SQL fronts use "stored" instead of a path.
// made <folder> lists pictures we made from another edition's scan (pictures.json beside them); add --publish to save them, slowly.
// preview <review.json> <front.jpg|stored> [output.webp] | publish <review.json> <front.jpg|stored> <preview SHA-256>
type Review = Omit<CatalogFront,"digest"|"width"|"height"> & {
    sourceHash: string; frontVerified: boolean; permission: "owner-approved" | "licensed";
    /** Corners in the upright source, clockwise from top left, or detect one whole card. */
    frame?: Quad | "detect";
};
const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

async function frameCard(original: Buffer, frame: NonNullable<Review["frame"]>) {
    const source = await decodePhoto(original);
    let corners = frame;
    if (corners === "detect") {
        const { image, scale } = await shrink(source, 900);
        const items = await detectItems(image);
        if (items.length !== 1 || items[0]!.kind !== "card") throw Error("Specify the four outer corners of the card.");
        corners = items[0]!.quad.map(p => ({ x: p.x / scale, y: p.y / scale })) as Quad;
    }
    if (!Array.isArray(corners) || corners.length !== 4 || corners.some(p => !p || !Number.isFinite(p.x) ||
        !Number.isFinite(p.y) || p.x < 0 || p.y < 0 || p.x >= source.width || p.y >= source.height)) throw Error("Corners outside the source.");
    const quad = corners;
    for (let i = 0; i < 4; i++) {
        const a = quad[i]!, b = quad[(i + 1) % 4]!, c = quad[(i + 2) % 4]!;
        if ((b.x - a.x) * (c.y - b.y) <= (b.y - a.y) * (c.x - b.x)) throw Error("Corners must form a clockwise card outline.");
    }
    const { data, width, height } = await warpQuad(source, quad);
    if (width / height < 0.5 || width / height > 0.92) throw Error("Check full-card framing.");
    // Restore the physical 63 by 88 mm proportions after correcting perspective.
    const w = Math.min(1575, width, Math.round(height * 63 / 88));
    return sharp(data, { raw: { width, height, channels: 3 } }).resize(w, Math.round(w * 88 / 63), { fit: "fill" });
}
export async function prepareFront(original: Buffer, review: Review) {
    if (original.length > 12_000_000 || review.frontVerified !== true ||
        !["owner-approved","licensed"].includes(review.permission) || review.sourceHash !== sha(original))
        throw Error("Check source hash, permission and front approval.");
    const input = sharp(original,{limitInputPixels:24_000_000});
    const m = await input.metadata();
    if (!["jpeg","png","webp"].includes(m.format) || (m.pages ?? 1) !== 1)
        throw Error("Use one reviewed still front.");
    const prepared = review.frame === undefined ? input.autoOrient().resize(1600,2200,{fit:"inside",withoutEnlargement:true})
        : await frameCard(original, review.frame);
    const { data:bytes, info } = await prepared.webp({lossless:true}).toBuffer({resolveWithObject:true});
    const {catalogId,language,name,set,number,edition,finish} = review;
    const photo = {catalogId,language,name,set,number,edition,finish,digest:sha(bytes),width:info.width,height:info.height};
    if (!validFront(photo) || bytes.length > 2_097_152 || info.width/info.height < 0.65 || info.width/info.height > 0.8)
        throw Error("Check exact printing, size and full-card framing.");
    return {photo,bytes};
}

export async function publishFront(pool:sql.ConnectionPool, review:Review, original:Buffer, approvedDigest:string) {
    const { photo,bytes } = await prepareFront(original,review);
    if (photo.digest !== approvedDigest) throw Error("Preview has changed. Review the prepared image.");
    return save(pool, photo, bytes, review);
}

export async function save(pool:sql.ConnectionPool, photo:CatalogFront, bytes:Buffer, review:Pick<Review, "sourceHash" | "permission">) {
    const result = await pool.request().input("hash",sql.Char(64),photo.digest)
        .input("catalog",sql.VarChar(40),photo.catalogId).input("name",sql.NVarChar(120),photo.name)
        .input("set",sql.NVarChar(120),photo.set).input("number",sql.VarChar(24),photo.number)
        .input("edition",sql.VarChar(20),photo.edition).input("finish",sql.VarChar(16),photo.finish)
        .input("w",sql.Int,photo.width).input("h",sql.Int,photo.height)
        .input("webp",sql.VarBinary(sql.MAX),bytes).input("original",sql.Char(64),review.sourceHash)
        .input("permission",sql.VarChar(32),review.permission).input("origin",sql.VarChar(8),photo.origin ?? "scan")
        .query(`INSERT INTO catalog.reference_images
            (image_sha, catalog_id, lang, card_name, set_name, collector_number, edition, finish,
             width, height, webp, original_sha, permission, origin)
            SELECT @hash, @catalog, 'en', @name, @set, @number, @edition, @finish, @w, @h, @webp, @original, @permission, @origin
            WHERE NOT EXISTS (SELECT 1 FROM catalog.reference_images WITH (UPDLOCK,HOLDLOCK)
                WHERE image_sha=@hash AND revoked_at IS NULL AND catalog_id=@catalog AND lang='en'
                AND edition=@edition AND finish=@finish AND card_name=@name AND set_name=@set
                AND collector_number=@number AND original_sha=@original AND permission=@permission)`);
    return { photo, inserted:result.rowsAffected[0] };
}

export interface MadePicture { file: string; sourceHash: string; catalogId: string; name: string; set: string; number: string; edition: CatalogFront["edition"]; finish: CatalogFront["finish"] }
/** Checks every picture we made before any is saved: its printing, size and file, and that no printing or picture is listed twice. */
export async function readMade(folder: string) {
    const list = JSON.parse(await readFile(path.join(folder, "pictures.json"), "utf8")) as MadePicture[];
    const digests = new Set<string>(), printings = new Set<string>(), ready: { photo: CatalogFront; file: string; sourceHash: string }[] = [];
    for (const { file, sourceHash, catalogId, name, set, number, edition, finish } of list) {
        const at = path.join(folder, path.basename(file)), bytes = await readFile(at), { format, width, height } = await sharp(bytes).metadata();
        const photo: CatalogFront = { catalogId, language: "en", name, set, number, edition, finish, digest: sha(bytes), width: width!, height: height!, origin: "made" };
        const printing = [catalogId, edition, finish].join("/");
        if (format !== "webp" || bytes.length > 2_097_152 || !validFront(photo) || !/^[a-f0-9]{64}$/.test(sourceHash) || digests.has(photo.digest) || printings.has(printing))
            throw Error(`Check ${file}.`);
        digests.add(photo.digest); printings.add(printing);
        ready.push({ photo, file: at, sourceHash });
    }
    return ready;
}

async function main([mode, manifest, input, digest]:string[]) {
    const settings = dbSettings();
    if (mode === "queue" && settings) {
        console.log(JSON.stringify(await reviewQueue(await getPool(settings)),null,2));
        return;
    }
    if (mode === "revoke" && settings && /^[a-f0-9]{64}$/.test(manifest)) {
        const pool = await getPool(settings);
        const result = await pool.request().input("hash",sql.Char(64),manifest)
            .query("UPDATE catalog.reference_images SET revoked_at=SYSUTCDATETIME() WHERE image_sha=@hash AND revoked_at IS NULL");
        console.log({revoked:result.rowsAffected[0]});
        return;
    }
    if (mode === "made" && manifest) {
        const ready = await readMade(manifest);
        if (input !== "--publish" || !settings) { console.log({ ready: ready.length, saved: 0 }); return; }
        const pool = await getPool(settings);
        let saved = 0;
        for (const [i, { photo, file, sourceHash }] of ready.entries()) {
            saved += (await save(pool, photo, await readFile(file), { sourceHash, permission: "owner-approved" })).inserted ?? 0;
            // The database is small and shared with the live site.
            if (i % 10 === 9) { console.log({ done: i + 1, saved }); await setTimeout(2_000); }
        }
        console.log({ ready: ready.length, saved });
        return;
    }
    if (!manifest || !input || !["preview","publish"].includes(mode)) throw Error("Supply preview or publish, review file and photo.");
    const review = JSON.parse(await readFile(manifest,"utf8")) as Review;
    if (input === "stored" && !settings) throw Error("No catalog database.");
    const original = input === "stored" ? await reviewedSource(await getPool(settings!),review.sourceHash) : await readFile(input);
    if (mode === "preview") {
        const {photo,bytes} = await prepareFront(original,review);
        if (digest) await writeFile(digest, bytes, { flag: "wx" });
        console.log({photo,size:bytes.length});
        return;
    }
    if (!settings || !digest) throw Error("Publish requires SQL and an approved preview hash.");
    console.log(await publishFront(await getPool(settings),review,original,digest));
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    main(process.argv.slice(2)).catch(err => {
        console.error("Catalog operation failed.",err.number ?? err.code ?? err.message);
        process.exitCode=1;
    }).finally(closePool);
}
