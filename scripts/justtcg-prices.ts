import "dotenv/config";
import { pathToFileURL } from "node:url";
import sql from "mssql";
import { moverPhotoPrinting, rowEdition } from "../shared/movers/photo.ts";
import { createCatalogLibrary, type CatalogFront } from "../server/db/catalog-images.ts";
import { localPool } from "../server/db/local-pool.ts";
import { savedPictures } from "../server/db/saved-card-pictures.ts";
import { displayName } from "../server/movers/rank.ts";
import { moversKey } from "../server/movers/schedule.ts";

// Saves JustTCG's prices, ungraded by condition and graded by company and grade, in the database on this computer only.
//   npm run justtcg-prices -- --pages 1        one page of the next part, then stops
//   npm run justtcg-prices                     carries on where it stopped, up to DAY_CALLS a day, and stops at the first refusal.
//                                            What it has read to the end is read again a week later
//   npm run justtcg-prices -- pictures         links the pictures again
//   npm run justtcg-prices -- count            shows what is saved, calling nothing
// work.card_prices has one row per printing and condition (or grade), with its newest price and the card's picture where we have that
// exact printing. work.card_price_history has the past prices: a day is there only when the price changed.

/** Calls a day and a month this import may use. JustTCG allows 1,000 and 10,000, and the daily Movers scan and Check value share them. */
const DAY_CALLS = 700, MONTH_CALLS = 6000;
/** Stops when JustTCG says fewer calls than this are left of the month's 10,000: a month of Movers scans, and Check value. */
const LEFT = 3000;
/** A part that was read to its end is read again after this long: just under a week, so the daily run a week later finds it due. */
const AGAIN_HOURS = 156;
const SPACING_MS = 2000;
const URL_CARDS = "https://api.justtcg.com/v2/cards";
const BASE = "game=pokemon&language=English&limit=100&include=periods.7d,periods.30d,periods.90d,price_history.1y";
/** Cards only: sealed boxes have their own condition. */
const CARDS = "graded=exclude&condition=NM,LP,MP,HP,DMG";
/** In order: what helps the price tests most comes first. */
export const PARTS = [
    { name: "ungraded cards from $20", query: "min_price=20&" + CARDS },
    { name: "graded from $20", query: "min_price=20&graded=only" },
    { name: "ungraded cards from $1", query: "min_price=1&" + CARDS },
    { name: "graded from $1", query: "min_price=1&graded=only" },
] as const;

interface Period { sales_count?: number | null }
interface Market { currency?: string | null; price?: number | null; price_status?: string | null; last_price?: number | null; updated_at?: number | null; last_sale_at?: number | null;
    periods?: Record<string, Period | null> | null; price_history?: { t: number; p: number }[] | Record<string, { t: number; p: number }[]> | null }
interface Variant { id?: string; condition?: string | null; printing?: string | null; language?: string | null; markets?: Market[] | null;
    grading?: { company?: string | null; grade?: number | null; grade_label?: string | null; qualifier?: string | null } | null }
interface Card { id?: string; name?: string | null; number?: string | null; set?: { name?: string | null } | null; external_ids?: { tcgplayer?: string | number | null } | null; variants?: Variant[] | null }
interface Page { data?: Card[]; meta?: { has_more?: boolean; cursor?: { next?: string | null } | null } | null }

const number = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? value : null;
const price = (value: unknown) => { const n = number(value); return n !== null && n > 0 ? n : null; };
const time = (value: unknown) => { const n = number(value); return n ? new Date(n * 1000).toISOString() : null; };
const text = (value: unknown, most: number) => String(value ?? "").trim().slice(0, most) || null;

/** The days a price changed, oldest first, from a list that may repeat a day (its last price counts) or a price. */
export function changes(points: readonly { t: number; p: number }[]): [day: string, price: number][] {
    const days = new Map<string, number>();
    for (const { t, p } of [...points].sort((a, b) => a.t - b.t)) if (number(t) && price(p)) days.set(new Date(t * 1000).toISOString().slice(0, 10), p);
    const list = [...days];
    return list.filter(([, p], index) => index === 0 || p !== list[index - 1]![1]);
}

/** One row for each English card's printing in each condition or grade that has, or once had, a price. */
export function priceRows(cards: readonly Card[]) {
    return cards.flatMap(card => (card.variants ?? []).flatMap(variant => {
        const market = variant.markets?.find(({ currency }) => (currency ?? "USD").toUpperCase() === "USD"), { grading } = variant, id = text(variant.id, 100);
        if (!id || !market || (variant.language ?? "English") !== "English" || !(grading ? grading.company : variant.condition && variant.condition !== "Sealed")) return [];
        const series = market.price_history, history = changes(Array.isArray(series) ? series : Object.values(series ?? {}).flat());
        const now = price(market.price), last = price(market.last_price);
        if (now === null && last === null && !history.length) return [];
        // JustTCG sends no past prices for graded cards, so ours build up from each reading.
        const seenAt = time(market.updated_at);
        if (!history.length && now !== null && seenAt) history.push([seenAt.slice(0, 10), now]);
        // A window JustTCG leaves out had no sales. With no windows at all, the count is unknown.
        const sales = (days: number) => market.periods ? number(market.periods[days + "d"]?.sales_count) ?? 0 : null;
        return [{ sourceId: id, tcgplayerId: text(card.external_ids?.tcgplayer, 20), name: text(displayName(card), 200), set: text(card.set?.name, 200), number: text(card.number, 40),
            printing: text(variant.printing, 60) ?? "Normal", condition: grading ? null : text(variant.condition, 40), company: grading ? text(grading.company, 10) : null,
            grade: grading ? number(grading.grade) : null, gradeLabel: grading ? text(grading.grade_label, 60) : null, qualifier: grading ? text(grading.qualifier, 20) : null,
            price: now, status: text(market.price_status, 12), lastPrice: last, seenAt, lastSaleAt: time(market.last_sale_at),
            sales7: sales(7), sales30: sales(30), sales90: sales(90), history }];
    }));
}
export type PriceRow = ReturnType<typeof priceRows>[number];

const TABLES = `IF SCHEMA_ID('work') IS NULL EXEC('CREATE SCHEMA work');
IF OBJECT_ID('work.card_prices') IS NULL CREATE TABLE work.card_prices (
    id int IDENTITY NOT NULL CONSTRAINT pk_card_prices PRIMARY KEY, source varchar(16) NOT NULL, source_id varchar(100) NOT NULL,
    tcgplayer_id varchar(20) NULL, card_name nvarchar(200) NULL, set_name nvarchar(200) NULL, collector_number nvarchar(40) NULL,
    printing nvarchar(60) NOT NULL, condition varchar(40) NULL, grading_company varchar(10) NULL, grade decimal(3,1) NULL, grade_label nvarchar(60) NULL, qualifier nvarchar(20) NULL,
    price decimal(12,2) NULL, price_status varchar(12) NULL, last_price decimal(12,2) NULL, price_seen_at datetime2(0) NULL, last_sale_at datetime2(0) NULL,
    sales_7d int NULL, sales_30d int NULL, sales_90d int NULL,
    /* The card, not a sold copy: our own picture (catalog.reference_images.image_sha), or a saved one (work.card_pictures.id). */
    picture_sha char(64) NULL, picture_id int NULL,
    saved_at datetime2(0) NOT NULL CONSTRAINT df_card_prices_saved DEFAULT SYSUTCDATETIME(),
    CONSTRAINT ux_card_prices_source UNIQUE (source, source_id), INDEX ix_card_prices_card (tcgplayer_id, printing));
IF OBJECT_ID('work.card_price_history') IS NULL CREATE TABLE work.card_price_history (
    price_id int NOT NULL CONSTRAINT fk_card_price_history REFERENCES work.card_prices(id), day date NOT NULL, price decimal(12,2) NOT NULL,
    CONSTRAINT pk_card_price_history PRIMARY KEY (price_id, day)) WITH (DATA_COMPRESSION = PAGE);
IF OBJECT_ID('work.card_price_parts') IS NULL CREATE TABLE work.card_price_parts (part varchar(40) NOT NULL PRIMARY KEY, next_cursor nvarchar(max) NULL, pages int NOT NULL, finished_at datetime2(0) NULL);
IF OBJECT_ID('work.card_price_calls') IS NULL CREATE TABLE work.card_price_calls (day date NOT NULL PRIMARY KEY, calls int NOT NULL);`;

/** Saves a page and where to carry on, together: a stop in between never loses or skips one. */
export async function savePage(pool: sql.ConnectionPool, part: string, rows: readonly PriceRow[], next: string | null) {
    const history = rows.flatMap(row => row.history.map(([day, p], index) => ({ s: row.sourceId, day, p, first: index === 0 })));
    const work = new sql.Transaction(pool);
    await work.begin();
    try {
        await new sql.Request(work).input("rows", sql.NVarChar(sql.MAX), JSON.stringify(rows.map(({ history: _, ...row }) => row))).query(`
            SELECT * INTO #new FROM OPENJSON(@rows) WITH (sourceId varchar(100), tcgplayerId varchar(20), name nvarchar(200), [set] nvarchar(200), number nvarchar(40), printing nvarchar(60),
                condition varchar(40), company varchar(10), grade decimal(3,1), gradeLabel nvarchar(60), qualifier nvarchar(20), price decimal(12,2), status varchar(12), lastPrice decimal(12,2),
                seenAt datetime2(0), lastSaleAt datetime2(0), sales7 int, sales30 int, sales90 int);
            MERGE work.card_prices WITH (HOLDLOCK) old USING (SELECT * FROM (SELECT *, ROW_NUMBER() OVER (PARTITION BY sourceId ORDER BY seenAt DESC) n FROM #new) x WHERE n=1) new
                ON old.source='justtcg' AND old.source_id=new.sourceId
            WHEN MATCHED THEN UPDATE SET tcgplayer_id=new.tcgplayerId, card_name=new.name, set_name=new.[set], collector_number=new.number, printing=new.printing, condition=new.condition,
                grading_company=new.company, grade=new.grade, grade_label=new.gradeLabel, qualifier=new.qualifier, price=new.price, price_status=new.status, last_price=new.lastPrice,
                price_seen_at=new.seenAt, last_sale_at=new.lastSaleAt, sales_7d=new.sales7, sales_30d=new.sales30, sales_90d=new.sales90, saved_at=SYSUTCDATETIME()
            WHEN NOT MATCHED THEN INSERT (source,source_id,tcgplayer_id,card_name,set_name,collector_number,printing,condition,grading_company,grade,grade_label,qualifier,price,price_status,last_price,price_seen_at,last_sale_at,sales_7d,sales_30d,sales_90d)
                VALUES ('justtcg',new.sourceId,new.tcgplayerId,new.name,new.[set],new.number,new.printing,new.condition,new.company,new.grade,new.gradeLabel,new.qualifier,new.price,new.status,new.lastPrice,new.seenAt,new.lastSaleAt,new.sales7,new.sales30,new.sales90);`);
        for (let at = 0; at < history.length; at += 20_000)
            await new sql.Request(work).input("days", sql.NVarChar(sql.MAX), JSON.stringify(history.slice(at, at + 20_000))).query(`
                MERGE work.card_price_history WITH (HOLDLOCK) old USING (SELECT p.id, d.day, MAX(d.p) p FROM OPENJSON(@days) WITH (s varchar(100), day date, p decimal(12,2), first bit) d
                    JOIN work.card_prices p ON p.source='justtcg' AND p.source_id=d.s
                    /* A year that starts later begins with a price already saved: that is no change. */
                    OUTER APPLY (SELECT TOP 1 h.price FROM work.card_price_history h WHERE d.first=1 AND h.price_id=p.id AND h.day<d.day ORDER BY h.day DESC) before
                    WHERE before.price IS NULL OR before.price<>d.p GROUP BY p.id, d.day) new ON old.price_id=new.id AND old.day=new.day
                WHEN MATCHED AND old.price<>new.p THEN UPDATE SET price=new.p
                WHEN NOT MATCHED THEN INSERT (price_id,day,price) VALUES(new.id,new.day,new.p);`);
        await new sql.Request(work).input("part", sql.VarChar(40), part).input("next", sql.NVarChar(sql.MAX), next).query(`
            UPDATE work.card_price_parts SET next_cursor=@next, pages+=1, finished_at=IIF(@next IS NULL,SYSUTCDATETIME(),NULL) WHERE part=@part;
            IF @@ROWCOUNT=0 INSERT work.card_price_parts VALUES(@part,@next,1,IIF(@next IS NULL,SYSUTCDATETIME(),NULL));`);
        await work.commit();
    } catch (error) { await work.rollback().catch(() => {}); throw error; }
    return { prices: rows.length, days: history.length };
}

export interface ImportOptions { pages?: number; key?: string; get?: typeof fetch; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void }
/** Reads the next pages and says why it stopped. */
export async function importPrices(pool: sql.ConnectionPool, { pages = Infinity, key = moversKey(), get = fetch, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), log = console.log }: ImportOptions = {}): Promise<string> {
    if (!key) throw Error("JUSTTCG_API_KEY is not set.");
    await pool.request().batch(TABLES);
    let read = 0;
    for (const part of PARTS) {
        const { recordset: [saved] } = await pool.request().input("part", sql.VarChar(40), part.name).query<{ next: string | null; done: Date | null }>(`SELECT next_cursor next,
            IIF(finished_at>DATEADD(hour,-${AGAIN_HOURS},SYSUTCDATETIME()),finished_at,NULL) done FROM work.card_price_parts WHERE part=@part`);
        if (saved?.done) continue;
        for (let cursor = saved?.next ?? null;;) {
            if (read >= pages) return "the pages asked for are in";
            const { recordset: [used] } = await pool.request().query<{ day: number; month: number }>(`SELECT ISNULL(SUM(IIF(day=CONVERT(date,SYSUTCDATETIME()),calls,0)),0) day, ISNULL(SUM(calls),0) month
                FROM work.card_price_calls WHERE day>DATEADD(day,-31,SYSUTCDATETIME())`);
            if (used!.day >= DAY_CALLS) return `today's ${DAY_CALLS} calls are used`;
            if (used!.month >= MONTH_CALLS) return `this month's ${MONTH_CALLS} calls are used`;
            if (read++) await sleep(SPACING_MS);
            // Counted before it is sent, so a call that fails still counts.
            await pool.request().query(`UPDATE work.card_price_calls SET calls+=1 WHERE day=CONVERT(date,SYSUTCDATETIME()); IF @@ROWCOUNT=0 INSERT work.card_price_calls VALUES(CONVERT(date,SYSUTCDATETIME()),1);`);
            const response = await get(`${URL_CARDS}?${BASE}&${part.query}${cursor ? "&cursor=" + encodeURIComponent(cursor) : ""}`,
                { headers: { "x-api-key": key, accept: "application/json" }, redirect: "error", signal: AbortSignal.timeout(120_000) });
            if (!response.ok) return `JustTCG answered ${response.status}`;
            const page = await response.json() as Page;
            if (!Array.isArray(page.data)) return "JustTCG's answer had no cards";
            const next = page.meta?.has_more === true ? page.meta.cursor?.next ?? null : null;
            if (page.meta?.has_more === true && (!next || next === cursor)) return "JustTCG said there is more but not where";
            const added = await savePage(pool, part.name, priceRows(page.data), next), left = response.headers.get("ratelimit-remaining");
            log(`${new Date().toISOString()} ${part.name}: ${page.data.length} cards, ${added.prices} prices, ${added.days} past prices; ${left ?? "unknown"} calls left`);
            if (left !== null && Number(left) < LEFT) return `only ${left} calls are left`;
            if (!next) break;
            cursor = next;
        }
    }
    return "everything is in";
}

/** Links each card to our picture, or to a saved one, when it shows that exact printing. A saved picture doesn't say its finish,
 *  so it counts only for a card with one finish besides reverse holo, and never for the reverse holo. Every link is made anew each time. */
export async function matchPictures(pool: sql.ConnectionPool) {
    const library = createCatalogLibrary(async () => (await pool.request().query<CatalogFront>(`SELECT catalog_id catalogId, lang language, card_name name, set_name [set], collector_number number,
        edition, finish, image_sha digest, width, height, origin, CAST(IIF(revoked_at IS NULL,0,1) AS bit) retired FROM catalog.reference_images WHERE lang='en'`)).recordset, async () => null);
    await Promise.all([library.refresh(), savedPictures.refresh()]);
    const { recordset } = await pool.request().query<{ name: string; set: string; number: string; printing: string }>(`SELECT DISTINCT card_name name, set_name [set], collector_number number, printing
        FROM work.card_prices WHERE card_name IS NOT NULL AND set_name IS NOT NULL AND collector_number IS NOT NULL`);
    const cards = recordset.map(card => ({ card, shown: moverPhotoPrinting({ ...card, tcgplayerId: "" }), key: [card.name, card.set, card.number].join("|") }));
    const finishes = new Map<string, Set<string | null>>();
    for (const { shown, key } of cards) if (shown.finish !== "reverse-holo") finishes.set(key, (finishes.get(key) ?? new Set()).add(shown.finish));
    const found = cards.flatMap(({ card, shown, key }) => {
        const sha = library.lookupPrinting(shown)?.match(/[a-f0-9]{64}/)?.[0];
        const id = sha || !shown.finish || shown.finish === "reverse-holo" || finishes.get(key)!.size > 1 ? undefined : savedPictures.lookup(shown, rowEdition(card))?.match(/\d+$/)?.[0];
        return sha || id ? [{ ...card, sha, id: id && Number(id) }] : [];
    });
    await pool.request().input("found", sql.NVarChar(sql.MAX), JSON.stringify(found)).query(`
        SELECT * INTO #found FROM OPENJSON(@found) WITH (name nvarchar(200), [set] nvarchar(200), number nvarchar(40), printing nvarchar(60), sha char(64), id int);
        UPDATE p SET picture_sha=f.sha, picture_id=f.id FROM work.card_prices p
            LEFT JOIN #found f ON f.name=p.card_name AND f.[set]=p.set_name AND f.number=p.collector_number AND f.printing=p.printing
            WHERE ISNULL(p.picture_sha,'')<>ISNULL(f.sha,'') OR ISNULL(p.picture_id,0)<>ISNULL(f.id,0);`);
    return { printings: recordset.length, matched: found.length };
}

const COUNT = `SELECT (SELECT COUNT(*) FROM work.card_prices WHERE condition<>'Sealed') ungraded, (SELECT COUNT(*) FROM work.card_prices WHERE condition='Sealed') sealed, (SELECT COUNT(*) FROM work.card_prices WHERE grading_company IS NOT NULL) graded,
    (SELECT COUNT(DISTINCT tcgplayer_id) FROM work.card_prices) cards, (SELECT COUNT(*) FROM work.card_prices WHERE picture_sha IS NOT NULL OR picture_id IS NOT NULL) withPicture,
    (SELECT COUNT_BIG(*) FROM work.card_price_history) pastPrices, (SELECT CONVERT(varchar(10),MIN(day)) FROM work.card_price_history) firstDay, (SELECT CONVERT(varchar(10),MAX(day)) FROM work.card_price_history) lastDay,
    (SELECT COUNT(*) FROM work.card_prices WHERE price_status='expired') expired, (SELECT ISNULL(SUM(calls),0) FROM work.card_price_calls) calls`;
export const countPrices = async (pool: sql.ConnectionPool) => (await pool.request().query(COUNT)).recordset[0];

async function main() {
    const [what, amount] = process.argv.slice(2), pages = what === "--pages" ? Number(amount) : Infinity;
    if (what && !["--pages", "pictures", "count"].includes(what) || !(pages > 0)) throw Error("Use --pages <number>, pictures or count.");
    const pool = localPool();
    await pool.connect();
    try {
        if (what !== "pictures" && what !== "count") console.log("Stopped:", await importPrices(pool, { pages }));
        if (what !== "count") console.log(JSON.stringify(await matchPictures(pool)));
        console.log(JSON.stringify(await countPrices(pool)));
    } finally { await pool.close(); }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
    main().catch(error => { console.error(error instanceof Error ? error.message : error); process.exitCode = 1; });
