import { createHash } from "node:crypto";
import sql from "mssql";
import { compareCardNumbers } from "../shared/card-number.ts";
import { moverCardName } from "../shared/movers/photo.ts";

// This file belongs only to the operator CLI. No images or private record keys
// are sent to the running app, and a candidate is never an approval.
interface Request {
    catalogId?: string | null; tcgplayerId?: string | null; name: string; set: string; number: string | null;
    edition: string | null; finish?: string | null;
}
type Entry = { sha:string; identity:string; collection?:string };
const words = (s:unknown) => String(s ?? "").trim().toLowerCase().replace(/\s+/g," ");
const setName = (s:unknown) => words(s).replace(/\s*\((?:shadowless|unlimited|1st edition)\)\s*$/i,"").replace(/^base$/,"base set");
const numberPattern = /^#?[A-Z-]*\d+[A-Z]*(?:\/[A-Z-]*\d+[A-Z]*)?$/i;
/** The grading export stores the subject and printed set in different fields.
 * A slab label can narrow a search. The operator still reads the printed card. */
function gradingIdentity(id: Record<string, unknown>) {
    const brand = words(id.brand).replace(/^pokemon\s+/, "");
    const set = brand === "game" ? "Base Set" : brand === "rocket" ? "Team Rocket" : brand;
    const title = words(id.card_name);
    return { name: id.subject, set, number: id.card_number,
        language: /\bjapanese\b/.test(brand + " " + title) ? "ja" : id.language,
        edition: /\b(?:1st|first)[ -]+edition\b/.test(title) ? "first-edition"
            : /\bshadowless\b/.test(title) ? "shadowless" : undefined };
}
function compatibleEdition(id: Record<string, unknown>, wanted: string | null) {
    if (!wanted) return true;
    for (const first of [id.firstEdition, id.first_edition]) {
        if (typeof first === "boolean" && first !== (wanted === "first-edition")) return false;
    }
    if (typeof id.shadowless === "boolean" && (id.shadowless && wanted === "unlimited" || !id.shadowless && wanted === "shadowless")) return false;
    const edition = words(id.edition).replace(/[-_]/g, " ");
    if (edition && edition !== "unknown" && edition !== wanted.replace(/-/g," ") &&
        !(edition === "1st edition" && wanted === "first-edition")) return false;
    const set = words(id.set ?? id.set_name ?? id.setName);
    return !(set.includes("shadowless") && wanted !== "shadowless" || set.includes("unlimited") && wanted !== "unlimited" ||
        /\b(?:1st|first)[ -]+edition\b/.test(set) && wanted !== "first-edition");
}

export function matchingFronts(want:Request, rows:readonly Entry[]) {
    const matches = new Set<string>();
    const number = words(want.number).replace(/\s+/g,"");
    if (!want.name || !want.set || !numberPattern.test(number)) return [];
    const name = words(want.tcgplayerId ? moverCardName(want) : want.name);
    for (const row of rows) {
        let id;
        try { id = JSON.parse(row.identity); } catch { continue; }
        if (!id || !/^[a-f0-9]{64}$/.test(row.sha)) continue;
        if (row.collection === "grading-tcg") id = gradingIdentity(id);
        if (words(id.name ?? id.card_name ?? id.cardName) !== name ||
            setName(id.set ?? id.set_name ?? id.setName) !== setName(want.set)) continue;
        const candidate = words(id.number ?? id.card_number ?? id.cardNumber).replace(/\s+/g,"");
        if (!numberPattern.test(candidate) || compareCardNumbers(candidate,number) !== true) continue;
        if (id.language && !["en","english"].includes(words(id.language))) continue;
        if (id.finish && want.finish && words(id.finish) !== want.finish) continue;
        if (!compatibleEdition(id,want.edition)) continue;
        matches.add(row.sha);
    }
    return [...matches].sort();
}

export async function reviewedSource(pool:sql.ConnectionPool, hash:string) {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw Error("Invalid source hash.");
    const result = await pool.request().input("hash", sql.Char(64),hash)
        .query<{jpeg:Buffer}>(`SELECT jpeg FROM training.card_photos WHERE side='front' AND image_sha=@hash
            UNION ALL SELECT f.image_bytes FROM media.photo_files f WHERE f.image_sha=@hash AND EXISTS (
                SELECT 1 FROM media.photo_sources s WHERE s.image_sha=f.image_sha AND s.side='front'
                AND s.collection IN ('camera','camera-crop','camera-check','single-export','pair-export','grading-tcg'))`);
    const bytes = result.recordset[0]?.jpeg;
    if (!bytes || createHash("sha256").update(bytes).digest("hex") !== hash) throw Error("Front hash mismatch.");
    return bytes;
}

export async function reviewQueue(pool:sql.ConnectionPool) {
    const gaps = await pool.request().query<Request>(`
        WITH gaps AS (
          SELECT JSON_VALUE(payload,'$.printing.catalogId') catalogId, JSON_VALUE(payload,'$.printing.tcgplayerId') tcgplayerId, JSON_VALUE(payload,'$.printing.name') name,
              JSON_VALUE(payload,'$.printing.set') [set], JSON_VALUE(payload,'$.printing.number') number,
              JSON_VALUE(payload,'$.printing.edition') edition, JSON_VALUE(payload,'$.printing.finish') finish
          FROM dbo.catalog_photo_labels WHERE JSON_VALUE(payload,'$.kind')='missing-front'
          UNION
          SELECT JSON_VALUE(detail_json,'$.catalogId'), JSON_VALUE(detail_json,'$.tcgplayerId'), JSON_VALUE(detail_json,'$.name'),
              JSON_VALUE(detail_json,'$.set'), JSON_VALUE(detail_json,'$.number'),
              JSON_VALUE(detail_json,'$.wanted'), NULL
          FROM dbo.catalog_photo_mismatches
        )
        SELECT g.* FROM gaps g WHERE (g.catalogId IS NOT NULL OR g.tcgplayerId IS NOT NULL) AND
          NOT EXISTS (SELECT 1 FROM catalog.reference_images i WHERE i.catalog_id=g.catalogId AND
            i.edition=g.edition AND (g.finish IS NULL OR g.finish=i.finish) AND i.revoked_at IS NULL) AND
          (g.finish IS NOT NULL OR NOT EXISTS (SELECT 1 FROM gaps t WHERE t.catalogId=g.catalogId AND
             t.edition=g.edition AND t.finish IS NOT NULL))
        ORDER BY g.name,g.catalogId,g.edition,g.finish`);
    if (!gaps.recordset.length) return [];
    const rows = await pool.request().query<Entry>(`SELECT image_sha sha, identity_json AS [identity], source AS collection
        FROM training.card_photos WHERE side='front' AND identity_json IS NOT NULL
        UNION SELECT image_sha, identity_json, collection FROM media.photo_sources WHERE side='front' AND identity_json IS NOT NULL
          AND collection IN ('camera','camera-crop','camera-check','single-export','pair-export','grading-tcg')`);
    const collections = new Map<string, Set<string>>();
    for (const row of rows.recordset) {
        const known = collections.get(row.sha) ?? new Set<string>();
        known.add(row.collection!);
        collections.set(row.sha, known);
    }
    return gaps.recordset.map(gap => {
        const candidates = matchingFronts(gap,rows.recordset);
        return { ...gap, candidates, collections: Object.fromEntries(candidates.map(hash => [hash, [...collections.get(hash)!]])) };
    });
}
