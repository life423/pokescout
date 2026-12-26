import { readdir } from "node:fs/promises";
import path from "node:path";
import type { RequestHandler } from "express";
import { compareCardNumbers } from "../../shared/card-number.ts";
import { isLibraryImage, isTwoEditionSet, printingEdition, type PhotoEdition } from "../../shared/catalog-photo.ts";
import { setsAgree } from "../../shared/sets.ts";
import { printedCatalogName, sameSet } from "../search/catalog/pkmnprices-catalog.ts";
import { localPool } from "./local-pool.ts";

// Card pictures kept as files on this computer, with a row each in work.card_pictures of its own database. Only the app
// running here can read them, so their addresses go to the page and never into anything the hosted app also reads.
export interface SavedPicture { id: number; name: string; set: string; number: string; /** The edition someone saw in the picture. Null until someone looks. */ seen: string | null; file: string; sha: string; type: string }
type Card = { name: string; set: string; number: string | null };
const FOLDER = "card-pictures", REFRESH_MS = 5 * 60_000, RETRY_MS = 60_000;
const TYPES: Record<string, string> = { "image/webp": ".webp", "image/jpeg": ".jpg", "image/png": ".png" };
const plainName = (name: string) => name.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, "");
const editionSet = (set: string) => isTwoEditionSet.key(set).replace(/^base$/, "base set");

/** A row whose file is a picture right inside the card-pictures folder. */
const usable = (row: SavedPicture) => Number.isSafeInteger(row.id) && row.id > 0 && Boolean(row.name && row.set && row.number) && path.isAbsolute(row.file) && path.normalize(row.file) === row.file &&
    path.basename(path.dirname(row.file)) === FOLDER && TYPES[row.type] === path.extname(row.file).toLowerCase();

export function createSavedPictures({ load, names = folder => readdir(folder), now = Date.now }: { load: () => Promise<SavedPicture[]>; names?: (folder: string) => Promise<string[]>; now?: () => number }) {
    let byName = new Map<string, SavedPicture[]>(), byId = new Map<number, SavedPicture>(), expires = 0, loading: Promise<void> | undefined;
    async function read() {
        const rows = (await load()).filter(usable), present = new Map<string, Set<string>>();
        for (const folder of new Set(rows.map(row => path.dirname(row.file)))) present.set(folder, new Set(await names(folder)));
        const nextNames = new Map<string, SavedPicture[]>(), nextIds = new Map<number, SavedPicture>();
        for (const row of rows) {
            if (!present.get(path.dirname(row.file))!.has(path.basename(row.file))) continue;
            // A few names end in the card's number: "Ampharos (H1)".
            const key = plainName(printedCatalogName({ name: row.name, number: row.number }));
            nextIds.set(row.id, row);
            nextNames.set(key, [...nextNames.get(key) ?? [], row]);
        }
        byName = nextNames; byId = nextIds; expires = now() + REFRESH_MS;
    }
    /** Without the database or the folder there are no saved pictures, and every card keeps the one it has. */
    const refresh = () => loading ??= read().catch(() => { byName = new Map(); byId = new Map(); expires = now() + RETRY_MS; }).finally(() => { loading = undefined; });
    /** The saved picture of this printing. A card printed in several editions gets one only when someone saw that edition in it. */
    function lookup(card: Card, edition: PhotoEdition | null | undefined): string | undefined {
        if (now() >= expires) void refresh();
        if (!byName.size) return undefined;
        const wanted = printingEdition(card.set, edition);
        const found = card.number ? (byName.get(plainName(card.name)) ?? []).filter(row => compareCardNumbers(row.number, card.number!) === true &&
            (wanted ? isTwoEditionSet(row.set) && editionSet(row.set) === editionSet(card.set) && row.seen === wanted : sameSet(row.set, card.set) || setsAgree(row.set, card.set))) : [];
        // Two different pictures would be a guess.
        return found.length && new Set(found.map(row => row.sha)).size === 1 ? `/catalog/pictures/${found[0]!.id}` : undefined;
    }
    /** The picture to show in place of `image`: ours stays first, then a saved one. */
    const prefer = <T extends string | null | undefined>(card: Card & { edition?: PhotoEdition | null }, image: T): T | string => image && isLibraryImage(image) ? image : lookup(card, card.edition) ?? image;
    const serve: RequestHandler = async (req, res) => {
        const id = req.params.id;
        if (now() >= expires) await refresh();
        const row = typeof id === "string" && /^[1-9]\d{0,8}$/.test(id) ? byId.get(Number(id)) : undefined;
        if (!row) { res.sendStatus(404); return; }
        res.set({ "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin", "Cache-Control": "private, max-age=3600" }).type(row.type);
        res.sendFile(path.basename(row.file), { root: path.dirname(row.file), cacheControl: false }, error => {
            if (error && !res.headersSent) { res.removeHeader("Cache-Control"); res.sendStatus(404); }
        });
    };
    return { refresh, lookup, prefer, serve };
}
export type SavedPictures = ReturnType<typeof createSavedPictures>;

/** Only on a computer with its own copy of the database: never in the hosted app or a test. */
export const hasSavedPictures = (env: NodeJS.ProcessEnv = process.env) => Boolean(env.POKESCOUT_LOCAL_SQL_PASSWORD) && !env.CONTAINER_APP_NAME && !env.NODE_TEST_CONTEXT;
export const savedPictures = createSavedPictures({ load: async () => {
    if (!hasSavedPictures()) return [];
    const pool = localPool();
    try {
        await pool.connect();
        return (await pool.request().query<SavedPicture>(`IF OBJECT_ID('work.card_pictures') IS NOT NULL
            SELECT id, card_name name, set_name [set], collector_number number, edition_seen seen, file_path [file], sha256 sha, content_type type FROM work.card_pictures`)).recordset ?? [];
    } finally { await pool.close().catch(() => {}); }
} });
