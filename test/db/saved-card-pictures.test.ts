import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import express from "express";
import { createSavedPictures, hasSavedPictures, type SavedPicture } from "../../server/db/saved-card-pictures.ts";
import { referenceForChoice } from "../../server/db/catalog-images.ts";
import { valueRoutes } from "../../server/value/routes.ts";
import { catalogPhotosForEdition, isAppImage, isSavedImage } from "../../shared/catalog-photo.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";

const root = await mkdtemp(path.join(os.tmpdir(), "saved-pictures-")), folder = path.join(root, "card-pictures");
await mkdir(folder);
test.after(() => rm(root, { recursive: true, force: true }));
for (const name of ["a.webp", "b.webp", "c.webp", "d.webp"]) await writeFile(path.join(folder, name), name);
await writeFile(path.join(root, "secret.webp"), "secret");
const row = (id: number, change: Partial<SavedPicture> = {}): SavedPicture => ({ id, name: "Pikachu", set: "Surging Sparks", number: "57/191", seen: null, file: path.join(folder, "a.webp"), sha: `sha-${id}`, type: "image/webp", ...change });
const open = async (...rows: SavedPicture[]) => { const pictures = createSavedPictures({ load: async () => rows }); await pictures.refresh(); return pictures; };
const OWN = `/catalog/images/${"a".repeat(64)}.webp`, REMOTE = "https://images.pkmnprices.com/cards/123.webp";

test("a saved picture needs the same name, set and number", async () => {
    const pictures = await open(row(1)), card = { name: "Pikachu", set: "Surging Sparks", number: "057/191" };
    assert.equal(pictures.lookup(card, null), "/catalog/pictures/1");
    for (const change of [{ name: "Raichu" }, { set: "Jungle" }, { number: "58/191" }, { number: null }]) assert.equal(pictures.lookup({ ...card, ...change }, null), undefined);
});

test("a card printed in several editions gets only the edition someone saw in the picture", async () => {
    const card = { name: "Machamp", set: "Base Set", number: "8/102" }, base = { ...card, file: path.join(folder, "b.webp") };
    const unseen = await open(row(1, base));
    for (const edition of ["first-edition", "shadowless", "unlimited", null] as const) assert.equal(unseen.lookup(card, edition), undefined);
    const seen = await open(row(1, { ...base, seen: "first-edition" }), row(2, { ...base, seen: "unknown" }));
    assert.equal(seen.lookup(card, "first-edition"), "/catalog/pictures/1");
    assert.equal(seen.lookup(card, "unlimited"), undefined);
    assert.equal(seen.lookup(card, null), undefined);
});

test("two different pictures of one card are a guess, so neither shows", async () => {
    const card = { name: "Pikachu", set: "Surging Sparks", number: "57/191" };
    assert.equal((await open(row(1), row(2))).lookup(card, null), undefined);
    assert.equal((await open(row(1), row(2, { sha: "sha-1" }))).lookup(card, null), "/catalog/pictures/1");
});

test("our own picture comes first, then a saved one, then the address used before", async () => {
    const pictures = await open(row(1)), card = { name: "Pikachu", set: "Surging Sparks", number: "57/191" };
    assert.equal(pictures.prefer(card, OWN), OWN);
    assert.equal(pictures.prefer(card, REMOTE), "/catalog/pictures/1");
    assert.equal(pictures.prefer({ ...card, name: "Raichu" }, REMOTE), REMOTE);
    assert.equal(pictures.prefer({ ...card, name: "Raichu" }, null), null);
    const choice = { ...card, catalogId: "pkmnprices-1", finishes: ["holo", "reverse-holo"], image: REMOTE } as CatalogChoice;
    const shown = referenceForChoice(choice, "any", "any", undefined, pictures);
    assert.deepEqual(catalogPhotosForEdition(shown, "any", "any").slice(0, 2), ["/catalog/pictures/1", REMOTE]);
    assert.equal(shown.image, REMOTE);
    assert.deepEqual(catalogPhotosForEdition({ ...shown, referenceImage: { url: OWN, edition: "unlimited", finish: "holo" } }, "any", "holo").slice(0, 2), [OWN, "/catalog/pictures/1"]);
});

test("without the database, the table or the file, nothing changes", async () => {
    const card = { name: "Pikachu", set: "Surging Sparks", number: "57/191" };
    const broken = createSavedPictures({ load: async () => { throw Error("no database"); } });
    await broken.refresh();
    assert.equal(broken.prefer(card, REMOTE), REMOTE);
    assert.equal((await open()).prefer(card, REMOTE), REMOTE);
    assert.equal((await open(row(1, { file: path.join(folder, "gone.webp") }))).prefer(card, REMOTE), REMOTE);
    assert.equal((await open(row(1, { file: path.join(root, "nowhere", "card-pictures", "a.webp") }))).prefer(card, REMOTE), REMOTE);
    assert.equal(hasSavedPictures({ POKESCOUT_LOCAL_SQL_PASSWORD: "x", CONTAINER_APP_NAME: "live" }), false);
    assert.equal(hasSavedPictures({}), false);
    assert.equal(hasSavedPictures({ POKESCOUT_LOCAL_SQL_PASSWORD: "x" }), true);
});

test("files are served only by a row's number and only from the card-pictures folder", async t => {
    const pictures = await open(row(1), row(2, { file: path.join(root, "secret.webp") }), row(3, { file: `${folder}${path.sep}..${path.sep}secret.webp` }), row(4, { type: "text/html" }));
    const server = express().get("/catalog/pictures/:id", pictures.serve).listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => server.close());
    const get = (id: string) => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/catalog/pictures/${id}`);
    const found = await get("1");
    assert.deepEqual([found.status, found.headers.get("content-type"), found.headers.get("x-content-type-options"), await found.text()], [200, "image/webp", "nosniff", "a.webp"]);
    for (const id of ["2", "3", "4", "9", "0", "01", "1.webp", "a.webp", "..%2Fsecret.webp", "%2e%2e%5csecret.webp"]) assert.equal((await get(id)).status, 404, id);
    assert.ok(isSavedImage("/catalog/pictures/1") && isAppImage(OWN));
    for (const bad of ["/catalog/pictures/../1", "https://evil.invalid/catalog/pictures/1", "/catalog/pictures/1?x", "/catalog/pictures/1\n"]) assert.ok(!isSavedImage(bad), bad);
});

test("Check value shows the saved picture and history keeps the address the live site can open", async t => {
    const pictures = await open(row(1)), kept: unknown[] = [];
    const printing = { catalogId: "pkmnprices-1", name: "Pikachu", set: "Surging Sparks", number: "57/191", finish: "holo", edition: null, variant: "Holofoil", image: REMOTE };
    const value = { printing, target: { kind: "raw", condition: "NM" }, estimate: { price: 1 }, conditions: [], sold: null, pokescout: null, checkedAt: "2026-12-25T00:00:00Z", tcgplayer: [], mix: null };
    const deps = { value: async () => value, prices: async () => ({ printing, tcgplayer: [] }), printings: async () => [{ ...printing, firstEdition: false }], creditsLeft: async () => 50_000 } as unknown as Parameters<typeof valueRoutes>[0];
    const app = express().use(express.json(), (_req, res, next) => { res.locals.account = { id: "someone" }; next(); }, valueRoutes(deps, { save: async (...args: unknown[]) => { kept.push(args); } } as never, pictures.prefer));
    const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
    t.after(() => server.close());
    const at = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const post = (where: string, body: unknown) => fetch(at + where, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(answer => answer.json());
    assert.equal((await post("/", { catalogId: "pkmnprices-1", target: value.target, remember: true })).printing.image, "/catalog/pictures/1");
    assert.equal((await post("/printings", { name: "Pikachu" })).options[0].image, "/catalog/pictures/1");
    assert.equal((await (await fetch(`${at}/prices?catalogId=pkmnprices-1`)).json()).printing.image, "/catalog/pictures/1");
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(kept.length, 1);
    assert.ok(JSON.stringify(kept).includes(REMOTE) && !JSON.stringify(kept).includes("/catalog/pictures/"));
});
