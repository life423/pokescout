import { createHash } from "node:crypto";
import { DefaultAzureCredential } from "@azure/identity";
import sql from "mssql";

// Private card photos in Azure file storage. Operator scripts only: the web app never reads them.
// Sign-in is the operator's own `az login`; the storage account allows no public or shared-key access.
export const isHash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);
export const isPhotoPath = (value: unknown, hash: string) =>
    typeof value === "string" && new RegExp(`^(?:media|training)/${hash}\\.[a-z0-9]{2,5}$`).test(value);

export type FetchPhoto = (path: string) => Promise<Buffer>;
let credential: DefaultAzureCredential | undefined;
export const fetchPhoto: FetchPhoto = async path => {
    const account = process.env.POKESCOUT_PHOTO_ACCOUNT?.trim() ?? "";
    if (!/^[a-z0-9]{3,24}$/.test(account)) throw Error("Set POKESCOUT_PHOTO_ACCOUNT to the photo storage account.");
    credential ??= new DefaultAzureCredential();
    const token = await credential.getToken("https://storage.azure.com/.default");
    const response = await fetch(`https://${account}.blob.core.windows.net/photos/${path}`, {
        headers: { Authorization: `Bearer ${token.token}`, "x-ms-version": "2023-11-03" }, signal: AbortSignal.timeout(60_000), redirect: "error" });
    if (!response.ok) throw Error(`Photo storage answered ${response.status}.`);
    return Buffer.from(await response.arrayBuffer());
};

/** The original bytes of one stored photo, checked against its hash. */
export async function openPhoto(path: string | null | undefined, hash: string, load: FetchPhoto = fetchPhoto) {
    if (!isHash(hash) || !isPhotoPath(path, hash)) throw Error("Photo has no stored file.");
    const bytes = await load(path!);
    if (createHash("sha256").update(bytes).digest("hex") !== hash) throw Error("Photo hash mismatch.");
    return bytes;
}

export interface StoredPhoto { sha: string; path: string | null; collection: string; side: string; name: string; item: string | null; identity: string | null }
/** Every word must appear in the photo's card details, file name, collection or eBay item number. */
export async function findPhotos(pool: sql.ConnectionPool, words: string[], limit = 50): Promise<StoredPhoto[]> {
    if (!words.length || words.length > 12) throw Error("Give one to twelve search words.");
    const request = pool.request().input("limit", sql.Int, limit);
    const where = words.map((word, i) => {
        request.input(`w${i}`, sql.NVarChar(200), `%${word.replace(/[\\%_[]/g, "\\$&")}%`);
        return `CONCAT(collection,' ',side,' ',name,' ',item,' ',[identity],' ',sha) LIKE @w${i} ESCAPE '\\'`;
    });
    return (await request.query<StoredPhoto>(`SELECT TOP (@limit) * FROM (
        SELECT s.image_sha sha, COALESCE(f.blob_path,t.blob_path) path, s.collection, s.side, s.relative_name name, s.item_id item, s.identity_json [identity]
        FROM media.photo_sources s LEFT JOIN media.photo_files f ON f.image_sha=s.image_sha
        LEFT JOIN training.card_photos t ON t.image_sha=s.image_sha
        UNION ALL
        SELECT t.image_sha, t.blob_path, t.source, t.side, CONCAT(t.card,'-',t.side), NULL, t.identity_json FROM training.card_photos t
        WHERE NOT EXISTS (SELECT 1 FROM media.photo_sources s WHERE s.image_sha=t.image_sha)
    ) photos WHERE ${where.join(" AND ")} ORDER BY collection, name, side`)).recordset;
}
