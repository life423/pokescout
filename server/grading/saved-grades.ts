import fs from "node:fs/promises";
import path from "node:path";
import { Router, type NextFunction, type Request, type Response } from "express";
import sql from "mssql";
import sharp from "sharp";
import { renameTitle, type SavedGrade } from "../../shared/collection/saved-grade.ts";
import { conditionName, type PhotoGradeResult } from "../../shared/photo-grade.ts";
import { dbSettings } from "../db/config.ts";
import { startDatabase } from "../db/index.ts";
import { getPool } from "../db/pool.ts";
import { DATA_DIR } from "../lib/paths.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { withFileLease } from "../lib/file-lease.ts";
import { ownerKey, putAway, type PutAwayStore } from "../history/put-away.ts";

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
type Row = { id: string; gradedAt: string; title: string | null; notes: string | null; result: PhotoGradeResult; thumbnail?: string };
const summary = ({ id, gradedAt, title, notes, result, thumbnail }: Row): SavedGrade => ({
    id, gradedAt, title, notes, card: result.card, psa: result.psa, cgc: result.cgc,
    condition: result.condition, conditionName: conditionName(result) || null, answers: result.noteAnswers ?? [],
    thumbnailUrl: thumbnail ? "/api/my-grades/" + id + "/thumbnail" : null,
});

export function savedGrades(directory = path.join(DATA_DIR, "my-grades"), settings = dbSettings()) {
    async function keyed(key: string) {
        if (!settings || !await startDatabase()) throw new Error("Grade storage is offline");
        return (await getPool(settings)).request().input("owner", sql.Char(64), key);
    }
    const query = (owner: string) => keyed(ownerKey(owner));
    const file = (key: string) => path.join(directory, key + ".json");
    async function local(key: string): Promise<Row[]> {
        try { return JSON.parse(await fs.readFile(file(key), "utf8")); }
        catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    }
    const update = (key: string, fn: (rows: Row[]) => Row[]) => withFileLease(file(key),
        async () => writeJsonAtomic(file(key), fn(await local(key))), { timeoutError: () => new Error("Grade history is busy") });
    async function read(owner: string, id?: string): Promise<Row[]> {
        if (!settings) return (await local(ownerKey(owner))).filter(row => !id || row.id === id);
        const request = await query(owner);
        if (id) request.input("id", sql.UniqueIdentifier, id);
        const rows = await request.query(`SELECT grade_id AS id, graded_at AS gradedAt, title, notes, result_json,
            CASE WHEN thumbnail IS NULL THEN 0 ELSE 1 END AS hasPhoto
            ${id ? ", thumbnail" : ""} FROM dbo.photo_grades_saved WHERE owner_id=@owner ${id ? "AND grade_id=@id" : ""}
            ORDER BY graded_at DESC`);
        return rows.recordset.map(row => ({ id: row.id.toLowerCase(), gradedAt: row.gradedAt.toISOString(),
            title: row.title, notes: row.notes, result: JSON.parse(row.result_json),
            thumbnail: row.thumbnail?.toString("base64") ?? (row.hasPhoto ? "available" : undefined) }));
    }
    return {
        async save(owner: string, result: PhotoGradeResult, notes: string | null, front: string) {
            if (result.status !== "graded") return;
            const photo = await sharp(Buffer.from(front.split(",")[1]!, "base64"), { limitInputPixels: 32_000_000 })
                .rotate().resize({ width: 180, height: 252, fit: "inside", withoutEnlargement: true }).jpeg({ quality: 78 }).toBuffer().catch(() => null);
            const row: Row = { id: result.id, gradedAt: new Date().toISOString(), notes, title: null,
                result: { ...result, costUsd: null, allowance: null, savedToGrades: true }, thumbnail: photo?.toString("base64") };
            if (!settings) return update(ownerKey(owner), rows => [row, ...rows]);
            await (await query(owner)).input("id", sql.UniqueIdentifier, row.id).input("notes", sql.NVarChar(500), notes)
                .input("result", sql.NVarChar(sql.MAX), JSON.stringify(row.result)).input("photo", sql.VarBinary(sql.MAX), photo)
                .query("INSERT dbo.photo_grades_saved(owner_id,grade_id,graded_at,notes,result_json,thumbnail) VALUES(@owner,@id,SYSUTCDATETIME(),@notes,@result,@photo)");
        },
        /** A closer look changed a grade already saved. */
        async update(owner: string, id: string, result: PhotoGradeResult) {
            const kept = { ...result, costUsd: null, allowance: null, savedToGrades: true };
            if (!settings) return update(ownerKey(owner), rows => rows.map(row => row.id === id ? { ...row, result: kept } : row));
            await (await query(owner)).input("id", sql.UniqueIdentifier, id).input("result", sql.NVarChar(sql.MAX), JSON.stringify(kept))
                .query("UPDATE dbo.photo_grades_saved SET result_json=@result WHERE owner_id=@owner AND grade_id=@id");
        },
        list: async (owner: string) => (await read(owner)).map(summary),
        get: async (owner: string, id: string) => (await read(owner, id))[0],
        async rename(owner: string, id: string, title: string | null) {
            if (!settings) return update(ownerKey(owner), rows => rows.map(row => row.id === id ? { ...row, title } : row));
            await (await query(owner)).input("id", sql.UniqueIdentifier, id).input("title", sql.NVarChar(80), title)
                .query("UPDATE dbo.photo_grades_saved SET title=@title WHERE owner_id=@owner AND grade_id=@id");
        },
        /** For good. `key` is the owner's key. */
        async erase(key: string, ids: readonly string[]) {
            if (!settings) return update(key, rows => rows.filter(row => !ids.includes(row.id)));
            await (await keyed(key)).input("ids", sql.NVarChar(sql.MAX), JSON.stringify(ids))
                .query(`SET XACT_ABORT ON; BEGIN TRANSACTION;
                    DECLARE @status int;
                    EXEC @status = sys.sp_getapplock @Resource='observation_writes', @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=5000;
                    IF @status < 0 THROW 51001, 'Grade history busy', 1;
                    INSERT dbo.grade_erasure(grade_key)
                      SELECT LOWER(CONVERT(char(64),HASHBYTES('SHA2_256',LOWER(CONVERT(varchar(36),grade_id))),2))
                      FROM dbo.photo_grades_saved WHERE owner_id=@owner AND grade_id IN (SELECT CONVERT(uniqueidentifier,value) FROM OPENJSON(@ids));
                    DELETE FROM dbo.grade_results WHERE row_key IN (SELECT grade_key FROM dbo.grade_erasure) AND JSON_VALUE(payload,'$.owner')=@owner;
                    DELETE FROM dbo.photo_grades_saved WHERE owner_id=@owner AND grade_id IN (SELECT CONVERT(uniqueidentifier,value) FROM OPENJSON(@ids));
                    COMMIT;`);
        },
    };
}

/** Grades are archived and deleted through /api/history, like past searches. */
export function gradeHistoryRoutes(store: Pick<ReturnType<typeof savedGrades>, "list" | "get" | "rename"> = savedGrades(), marks: Pick<PutAwayStore, "of"> = putAway()) {
    const router = Router();
    router.use((_req, res, next) => {
        res.set("Cache-Control", "private, no-store");
        if (!res.locals.account?.id) { res.status(401).json({ error: "Sign in to see your grades." }); return; }
        next();
    });
    router.get("/", async (_req, res) => {
        const [grades, put] = await Promise.all([store.list(res.locals.account.id), marks.of(res.locals.account.id)]);
        res.json(grades.flatMap(grade => { const state = put.get(grade.id); return state === "deleted" ? [] : { ...grade, ...(state && { archived: true }) }; }));
    });
    router.param("id", async (_req, res, next, id: string) => {
        try {
            const [row, put] = uuid.test(id) ? await Promise.all([store.get(res.locals.account.id, id), marks.of(res.locals.account.id)]) : [];
            if (!row || put?.get(row.id) === "deleted") { res.status(404).json({ error: "Grade not found." }); return; }
            res.locals.row = row;
            next();
        } catch (error) { next(error); }
    });
    router.get("/:id", (_req, res) => { res.json(res.locals.row.result); });
    router.get("/:id/thumbnail", (_req, res) => {
        if (!res.locals.row.thumbnail) { res.sendStatus(404); return; }
        res.type("jpeg").send(Buffer.from(res.locals.row.thumbnail, "base64"));
    });
    router.patch("/:id", async (req, res) => {
        const title = req.body?.title;
        const next = typeof title === "string" || title === null ? renameTitle(summary(res.locals.row), title ?? "") : null;
        if (!next?.ok) { res.status(400).json({ error: next?.error ?? "Enter a title." }); return; }
        await store.rename(res.locals.account.id, res.locals.row.id, next.title);
        res.json({ title: next.title });
    });
    router.use((error: unknown, _req: Request, res: Response, next: NextFunction) => {
        if (res.headersSent) { next(error); return; }
        console.error("My grades failed:", error instanceof Error ? error.message : error);
        res.status(503).json({ error: "Your grades can't be reached right now. Try again in a few minutes." });
    });
    return router;
}
