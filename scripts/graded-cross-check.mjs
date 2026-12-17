// Independent check of a graded search, outside the app's pipeline and with no AI.
// Searches eBay Buy It Now directly with several wordings, sorted by price plus
// shipping to one ZIP, and lists every listing at or below a cutoff in a photo
// contact sheet for a person to judge. With --search it also marks which listings
// the app's saved search fetched, so a missed copy shows whether eBay ever returned it.
//   node scripts/graded-cross-check.mjs --name "Blastoise" --number 2/102 --set "Base Set" --year 1999 \
//     --grader PSA --grade 9 --cutoff 966.94 [--zip 76133] [--search 033b5b47] [--out cross-check]
// After judging the contact sheet, pass the genuine listing ids and the app's pick ids to score the search:
//     ... --genuine 117571532884,920251341912,128244351176 --picks 117571532884,920251341912,128244351176
import { createHash } from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";

const root = path.resolve(import.meta.dirname, "..");
const { values: arg } = parseArgs({ options: Object.fromEntries(["name", "number", "set", "year", "grader", "grade", "cutoff", "zip", "search", "out", "genuine", "picks"]
    .map(key => [key, { type: "string" }])) });
if (!arg.name || !arg.grader || !arg.grade || !arg.cutoff) throw new Error("Required: --name, --grader, --grade and --cutoff.");
const env = Object.fromEntries((await fs.readFile(path.join(root, ".env"), "utf8").catch(() => "")).split(/\r?\n/)
    .map(line => /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line)).filter(Boolean).map(([, key, value]) => [key, value.trim().replace(/^["']|["']$/g, "")]));
const id = process.env.EBAY_CLIENT_ID ?? env.EBAY_CLIENT_ID, secret = process.env.EBAY_CLIENT_SECRET ?? env.EBAY_CLIENT_SECRET;
if (!id || !secret) throw new Error("EBAY_CLIENT_ID and EBAY_CLIENT_SECRET are missing from .env.");
const zip = arg.zip ?? "76133", cutoff = Number(arg.cutoff), slab = `${arg.grader} ${arg.grade}`;

const tokenResponse = await fetch("https://api.ebay.com/identity/v1/oauth2/token", { method: "POST",
    headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString("base64")}`, "Content-Type": "application/x-www-form-urlencoded" },
    body: "grant_type=client_credentials&scope=https%3A%2F%2Fapi.ebay.com%2Foauth%2Fapi_scope" });
if (!tokenResponse.ok) throw new Error(`eBay sign-in failed (${tokenResponse.status}).`);
const { access_token: token } = await tokenResponse.json();

// Wordings sellers actually use, from strict to loose. eBay requires every word.
const short = arg.number?.split("/")[0]?.replace(/^0+(?=\d)/, "");
const wordings = [...new Set([
    `${arg.name} ${slab}`, `pokemon ${arg.name} ${slab}`,
    arg.number && `${arg.name} ${arg.number} ${slab}`, short && `${arg.name} #${short} ${slab}`,
    arg.set && `${arg.name} ${arg.set} ${slab}`, arg.year && `${arg.name} holo ${slab} ${arg.year}`,
].filter(Boolean))];
// With the Graded condition, with no condition (miscategorized slabs) and outside the singles category.
const scopes = [{ category_ids: "183454", condition: "conditionIds:{2750}," }, { category_ids: "183454", condition: "" }, { category_ids: "", condition: "" }];
const found = new Map();
for (const q of wordings) for (const scope of scopes) {
    const params = new URLSearchParams({ q, sort: "price", limit: "200", filter: `buyingOptions:{FIXED_PRICE},${scope.condition}deliveryCountry:US` });
    if (scope.category_ids) params.set("category_ids", scope.category_ids);
    const response = await fetch(`https://api.ebay.com/buy/browse/v1/item_summary/search?${params}`, { headers: { Authorization: `Bearer ${token}`,
        "X-EBAY-C-MARKETPLACE-ID": "EBAY_US", "X-EBAY-C-ENDUSERCTX": `contextualLocation=${encodeURIComponent(`country=US,zip=${zip}`)}` } });
    if (!response.ok) { console.warn(`"${q}" failed (${response.status})`); continue; }
    for (const item of (await response.json()).itemSummaries ?? []) {
        const price = Number(item.price?.value), ship = item.shippingOptions?.[0]?.shippingCost?.value;
        const total = ship == null ? null : price + Number(ship);
        if ((total ?? price) > cutoff) continue;
        const entry = found.get(item.itemId) ?? { id: item.itemId, title: item.title, price, total, url: item.itemWebUrl,
            image: item.image?.imageUrl, seller: item.seller, condition: item.condition, wordings: [] };
        entry.wordings.push(`${q}${scope.condition ? " (Graded)" : scope.category_ids ? "" : " (any category)"}`);
        found.set(item.itemId, entry);
    }
}

// Which listings the app's saved search fetched, if one is named.
const fetched = new Set();
let excluded = 0;
if (arg.search) {
    const dir = path.join(path.resolve(process.env.POKEMON_FLIPPER_DATA_DIR ?? env.POKEMON_FLIPPER_DATA_DIR ?? path.join(root, "data")), "price-cache");
    for (const file of await fs.readdir(dir).catch(() => [])) {
        const saved = JSON.parse(await fs.readFile(path.join(dir, file), "utf8").catch(() => "null"));
        if (!saved?.key?.startsWith("private-search-work") || !saved.data?.searchId?.startsWith(arg.search)) continue;
        // The saved search keeps the rows it kept; excluded listings are only counted.
        for (const list of [saved.data.verified, saved.data.candidates]) if (Array.isArray(list)) for (const row of list) fetched.add(row.id);
        excluded += typeof saved.data.excluded === "number" ? saved.data.excluded : 0;
    }
    if (!fetched.size) console.warn(`No saved search starting with ${arg.search} was found.`);
}

const rows = [...found.values()].sort((a, b) => (a.total ?? a.price) - (b.total ?? b.price));
const out = path.resolve(arg.out ?? path.join(root, "data", "cross-check"));
await fs.mkdir(out, { recursive: true });
const slug = createHash("sha1").update(JSON.stringify(arg)).digest("hex").slice(0, 8);
const money = value => value == null ? "no shipping quote" : `$${value.toFixed(2)}`;
const esc = text => String(text).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const html = `<!DOCTYPE html><meta charset="utf-8"><title>${esc(`${arg.name} ${slab} at or below $${cutoff}`)}</title>
<style>body{font:14px system-ui;background:#111;color:#eee;margin:16px}div.grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:12px}
figure{margin:0;background:#1c1c24;padding:8px;border-radius:8px}img{width:100%;height:300px;object-fit:contain;background:#000}a{color:#9cf}.app{color:#8f8}.miss{color:#fb6}</style>
<h1>${esc(`${arg.name} ${slab}`)}: ${rows.length} listings at or below $${cutoff} (ZIP ${zip})</h1><p>Judge each photo yourself: right card, set, number, grader, grade, English, not a reprint.</p>
<div class="grid">${rows.map(row => `<figure><a href="${esc(row.url)}"><img src="${esc(row.image ?? "")}" loading="lazy"></a>
<figcaption>${money(row.total ?? row.price)}${row.total == null ? " (item only, no shipping quote)" : ""} · ${esc(row.seller?.feedbackPercentage ?? "?")}%<br>${esc(row.title)}<br>
${arg.search ? fetched.has(row.id) ? `<span class="app">fetched by the app</span>` : `<span class="miss">not kept by the app</span>` : ""}<br><small>${esc(row.id)}</small></figcaption></figure>`).join("")}</div>`;
await fs.writeFile(path.join(out, `${slug}.html`), html);
await fs.writeFile(path.join(out, `${slug}.json`), JSON.stringify({ arg: { ...arg, zip }, wordings, rows: rows.map(row => ({ ...row, fetchedByApp: arg.search ? fetched.has(row.id) : undefined })) }, null, 1));
console.log(`${rows.length} listings at or below $${cutoff} from ${wordings.length} wordings x ${scopes.length} scopes.`);
if (arg.search) console.log(`${rows.filter(row => !fetched.has(row.id)).length} were not among the app's kept listings for ${arg.search}` +
    `${excluded ? ` (the app also fetched and excluded ${excluded} it doesn't name)` : ""}. This check searches wider than the app, so most are other products.`);
console.log(`Contact sheet: ${path.join(out, `${slug}.html`)}`);
// A hit means the app's picks are exactly the cheapest genuine copies a person found here.
if (arg.genuine && arg.picks) {
    const bare = value => value.replace(/^v1\|/, "").replace(/\|0$/, "");
    const genuine = new Set(arg.genuine.split(",").map(item => bare(item.trim())));
    const picks = arg.picks.split(",").map(item => bare(item.trim()));
    const cheapest = rows.filter(row => genuine.has(bare(row.id))).slice(0, picks.length).map(row => bare(row.id));
    const missed = cheapest.filter(item => !picks.includes(item));
    console.log(missed.length ? `MISS: cheaper genuine copies the app didn't pick: ${missed.join(", ")}` : `HIT: the app's ${picks.length} picks are the cheapest genuine copies.`);
}
