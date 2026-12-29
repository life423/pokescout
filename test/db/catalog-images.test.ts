import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { once } from "node:events";
import express from "express";
import sharp from "sharp";
import { loadSchemaFiles } from "../../server/db/migrate.ts";
import { createCatalogLibrary, referenceForChoice } from "../../server/db/catalog-images.ts";
import { catalogPhotosForEdition, isLibraryImage } from "../../shared/catalog-photo.ts";
import { moverPhotoPrinting } from "../../shared/movers/photo.ts";
import { prepareFront } from "../../scripts/catalog-images.ts";
import { withCatalogPhotoEditions, photoForPrinting } from "../../server/search/catalog/catalog-photo-edition.ts";

const hash = (s: Buffer) => createHash("sha256").update(s).digest("hex");
const blank = await sharp({create:{ width:365,height:500,channels:3,background:"#346" }}).withMetadata().jpeg().toBuffer();
const jpg = { catalogId:"pkmnprices-247",name:"Example",set:"Base Set",number:"50/102",edition:"first-edition",finish:"non-holo",language:"en" };
const review = { ...jpg, sourceHash:hash(blank), frontVerified:true, permission:"owner-approved" };
const asset = await sharp(blank).webp({lossless:true}).toBuffer();
const digest = hash(asset);
const url = "/catalog/images/"+digest+".webp";
const row = { ...jpg, digest, width:365,height:500,privateField:"secret" };
const choice = {name:jpg.name,catalogId:jpg.catalogId,set:jpg.set,number:"050/102", finishes:["non-holo"],image:"https://images.pkmnprices.com/other.webp"};

test("catalog migration isolates approved assets from offline material",async()=>{
    const sql = (await loadSchemaFiles()).find(f=>f.name==="reference_images")!.batches.join("\n");
    assert.match(sql,/CREATE TABLE catalog\.reference_images/);
    assert.doesNotMatch(sql,/training\.|seller|listing_id/i);
    assert.match(sql,/revoked_at/);
});
test("offline publication requires the reviewed original and preserves all printed pixels without EXIF",async()=>{
    const { bytes, photo } = await prepareFront(blank,review);
    assert.equal(photo.digest,hash(bytes));
    const m=await sharp(bytes).metadata();
    assert.equal(m.format,"webp"); assert.equal(m.exif,undefined);
    assert.deepEqual(await sharp(bytes).raw().toBuffer(),await sharp(blank).raw().toBuffer());
    for(const change of [{frontVerified:false},{sourceHash:"0".repeat(64)},{permission:""},{edition:"any"},{finish:"any"},{number:"50"},{language:"jp"},{catalogId:"invalid"}]){
        await assert.rejects(prepareFront(blank,{...review,...change}));
    }
});
test("a confirmed printing bypasses optional paid checks in Find and Value, and never leaks to another edition or finish",async()=>{
    const lib=createCatalogLibrary(async()=>[row],async()=>asset);
    await lib.refresh();
    const decorated=referenceForChoice(choice,"first-edition","non-holo",lib);
    assert.equal(decorated.image,choice.image);
    assert.equal(choice.referenceImage,undefined);
    assert.deepEqual(catalogPhotosForEdition(decorated,"first-edition","non-holo"),[url]);
    for (const [edition,finish] of [["unlimited","non-holo"],["shadowless","non-holo"],["first-edition","holo"],["any","non-holo"]]){
        assert.ok(!catalogPhotosForEdition(decorated,edition,finish).includes(url));
    }
    for(const change of [{name:"Other"},{set:"Jungle"},{number:"50/103"},{catalogId:"pkmnprices-123"},{set:"Base Set (Shadowless)"},{edition:"unlimited"},{finishes:["holo"]}]){
        assert.equal(referenceForChoice({...choice,...change},"first-edition","non-holo",lib).referenceImage,undefined);
    }
    assert.equal(referenceForChoice({...choice,finishes:["non-holo","holo"]},"first-edition","any",lib).referenceImage,undefined);
    let calls=0;
    const read=async()=>{calls++; return null;};
    await withCatalogPhotoEditions([decorated],undefined,read,"first-edition");
    assert.equal(await photoForPrinting({...choice,finish:"non-holo"},"first-edition",{label:read,library:lib}),url);
    assert.equal(calls,0);
    assert.ok(isLibraryImage(url));
    for(const bad of ["https://evil.invalid"+url,"/"+url,url+"?q=1",url+"/..",url+"\n"]) assert.ok(!isLibraryImage(bad));
});

test("preparing a stock photo rectifies the reviewed corners and rejects a crossed or clipped outline", async () => {
    const frame = [{x:12,y:10},{x:340,y:14},{x:345,y:480},{x:18,y:483}];
    const a = await prepareFront(blank,{...review,frame});
    const b = await prepareFront(blank,{...review,frame});
    assert.equal(a.photo.digest,b.photo.digest);
    assert.ok(Math.abs(a.photo.width / a.photo.height - 63/88) < .002);
    await assert.rejects(prepareFront(blank,{...review,frame:[frame[0],frame[2],frame[1],frame[3]]}),/clockwise/);
    await assert.rejects(prepareFront(blank,{...review,frame:[{x:-1,y:0},...frame.slice(1)]}),/outside/);
});

test("a single-edition printing with a known finish can use its standard library photo",async()=>{
    const single = {...row,set:"Modern Set",edition:"unlimited"};
    const lib = createCatalogLibrary(async()=>[single],async()=>asset);
    await lib.refresh();
    const card = {...choice,set:single.set};
    const decorated = referenceForChoice(card,"any","any",lib);
    assert.equal(catalogPhotosForEdition(decorated,"any","any")[0],url);
    assert.equal(await photoForPrinting({...card,finish:"non-holo"},null,{library:lib}),url);
});
test("read-only API projects approved fields, checks image digest, coalesces loads and honors revocation",async t=>{
    let active=true, now=0, reads=0, loads=0, bad=false;
    const lib=createCatalogLibrary(async()=>{loads++;return active?[row]:[];}, async()=>{reads++;return bad?blank:asset;},()=>now);
    await Promise.all([lib.refresh(),lib.refresh()]);
    assert.equal(loads,1);
    const app=express();
    app.get("/api/catalog/photos/:id/:edition/:finish",lib.metadata);
    app.get("/catalog/images/:digest.webp",lib.image);
    const server=app.listen(0,"127.0.0.1");
    t.after(()=>server.close());
    await once(server,"listening");
    const open=(path:string)=>fetch("http://127.0.0.1:"+server.address().port+path);
    const path="/api/catalog/photos/pkmnprices-247/first-edition/non-holo";
    const result=await open(path);
    assert.equal(result.status,200);
    const metadata=await result.json();
    assert.deepEqual(metadata,{...jpg,width:365,height:500,origin:"scan",url});
    assert.equal((await open(path.replace("first-edition","unlimited"))).status,404);
    assert.equal((await open(url.replace(digest,"0".repeat(64)))).status,404);
    assert.equal(reads,0);
    const [one,two]=await Promise.all([open(url),open(url)]);
    assert.equal(one.headers.get("content-type"),"image/webp");
    assert.equal(one.headers.get("x-content-type-options"),"nosniff");
    assert.deepEqual(Buffer.from(await one.arrayBuffer()),asset);
    assert.equal(two.status,200); assert.equal(reads,1);
    now+=300_000;bad=true;
    // The first Find after idle still knows the URL. The list is approved afresh, but a picture still on it isn't read from SQL again.
    assert.equal(referenceForChoice(choice,"first-edition","non-holo",lib).referenceImage?.url,url);
    assert.equal((await open(url)).status,200);
    assert.deepEqual([loads,reads],[2,1]);
    now+=300_000;active=false;
    assert.equal((await open(path)).status,404);
    assert.equal((await open(url)).status,404);
});
test("unavailable SQL does not delay Find, return a different printing or crash",async()=>{
    const lib=createCatalogLibrary(async()=>{throw Error("SQL offline")},async()=>null);
    await lib.refresh();
    assert.equal(referenceForChoice(choice,"first-edition","non-holo",lib),choice);
});

test("Movers resolves a reviewed library image only for one unambiguous complete printing", async () => {
    let rows = [row], now = 1;
    const lib = createCatalogLibrary(async () => rows, async () => asset, () => now);
    await lib.refresh();
    const moving = { name: "Example (50)", set: "Base Set", number: "050/102", printing: "1st Edition Normal", tcgplayerId: "314" };
    const printing = moverPhotoPrinting(moving);
    assert.equal(lib.lookupPrinting(printing), url);
    for (const change of [{ number: "50" }, { number: "50/100" }, { edition: "shadowless" }, { name: "Other" }, { finish: null }])
        assert.equal(lib.lookupPrinting({ ...printing, ...change }), undefined);
    assert.equal(moverPhotoPrinting({ ...moving, printing: "Cosmos Holofoil" }).finish, null);
    for (const [printing, finish] of [["Unlimited", "non-holo"], ["1st Edition", "non-holo"], ["Unlimited Holofoil", "holo"], ["1st Edition Holofoil", "holo"]] as const) assert.equal(moverPhotoPrinting({ ...moving, printing }).finish, finish, printing);
    rows = [row, { ...row, catalogId: "pkmnprices-248" }];
    now += 300_000;
    await lib.refresh();
    assert.equal(lib.lookupPrinting(printing), undefined);
});

test("a promo numbered without a total is served for that exact number and printing only", async () => {
    const promo = { ...row, catalogId: "tcgdex-bwp-BW19", name: "Zoroark", set: "Black and White Promos", number: "BW19", edition: "unlimited", finish: "holo" };
    const lib = createCatalogLibrary(async () => [promo], async () => asset);
    await lib.refresh();
    const printing = moverPhotoPrinting({ name: "Zoroark", set: promo.set, number: "BW19", printing: "Holofoil", tcgplayerId: "1" });
    assert.equal(lib.lookupPrinting(printing), url);
    for (const change of [{ number: "BW91" }, { number: "19" }, { set: "XY Promos" }, { finish: "non-holo" }])
        assert.equal(lib.lookupPrinting({ ...printing, ...change }), undefined);
    const card = { ...choice, catalogId: "pkmnprices-7", name: "Zoroark", set: promo.set, number: "BW19", finishes: ["holo"] };
    assert.equal(referenceForChoice(card, "any", "any", lib).referenceImage?.url, url);
});

for (const set of ["Arceus", "Platinum Arceus"]) test(`Movers keeps standalone AR1 and AR2 distinct in ${set}`, async () => {
    const cards = ["AR1", "AR2"].map((number, i) => ({
        ...row, catalogId: "tcgplayer-" + (101 + i), set, name: "Arceus", number,
        edition: "unlimited", finish: "holo", digest: hash(Buffer.from(number)),
    }));
    const lib = createCatalogLibrary(async () => cards, async () => asset);
    await lib.refresh();
    for (const [i, card] of cards.entries()) {
        const printing = moverPhotoPrinting({ ...card, tcgplayerId: String(101 + i), printing: "Holofoil" });
        assert.equal(lib.lookupPrinting(printing), "/catalog/images/" + card.digest + ".webp", card.number);
        for (const change of [{ number: i ? "AR1" : "AR2" }, { number: "1" }, { number: "AR1/99" },
            { name: "Arceus V" }, { set: "Platinum" }, { finish: "reverse-holo" }, { edition: "first-edition" }])
            assert.equal(lib.lookupPrinting({ ...printing, ...change }), undefined, JSON.stringify(change));
    }
    const wrong = { ...cards[0], set: "Base Set" };
    const other = createCatalogLibrary(async () => [wrong], async () => asset);
    await other.refresh();
    assert.equal(other.lookupPrinting(moverPhotoPrinting({ ...wrong, tcgplayerId: "101", printing: "Holofoil" })), undefined);
});

test("catalog IDs cannot turn a partial number into a full fraction", async () => {
    const lib = createCatalogLibrary(async () => [row], async () => asset);
    await lib.refresh();
    assert.equal(lib.lookup({ ...choice, number: "050" }, row.edition, row.finish), undefined);
});

test("a variant keeps its own picture beside the ordinary card, under lettered and three-digit numbers too", async () => {
    const ordinary = { ...row, catalogId: "tcgdex-bw11-19", name: "Charizard", set: "Legendary Treasures", number: "19/113", edition: "unlimited", finish: "holo" };
    const variants = [["226672", "Charizard - 19/113 (Cosmos Holo)", "Miscellaneous Cards & Products", "019/113"], ["148344", "Karen", "Alternate Art Promos", "XY177a"],
        ["148342", "Hex Maniac - 75a/98", "Alternate Art Promos", "075a/098"], ["88067", "Pikachu", "Nintendo Promos", "012"]]
        .map(([id, name, set, number]) => ({ ...ordinary, catalogId: "tcgplayer-" + id, name: name!, set: set!, number: number!, digest: hash(Buffer.from(id!)) }));
    const lib = createCatalogLibrary(async () => [ordinary, ...variants], async () => asset);
    await lib.refresh();
    for (const v of [ordinary, ...variants])
        assert.equal(lib.lookupPrinting(moverPhotoPrinting({ tcgplayerId: v === ordinary ? "1" : v.catalogId.slice("tcgplayer-".length), name: v.name, set: v.set, number: v.number, printing: "Holofoil" })), "/catalog/images/" + v.digest + ".webp", v.number);
    const special = moverPhotoPrinting({ tcgplayerId: "226672", name: variants[0].name, set: variants[0].set, number: "19/113", printing: "Holofoil" });
    for (const change of [{ tcgplayerId: "1" }, { tcgplayerId: undefined }, { name: "Charizard" }, { number: "19/114" }, { finish: "reverse-holo" }])
        assert.equal(lib.lookupPrinting({ ...special, ...change }), undefined, JSON.stringify(change));
    assert.equal(lib.lookupPrinting(moverPhotoPrinting({ tcgplayerId: "148344", name: "Karen", set: "Alternate Art Promos", number: "XY177", printing: "Holofoil" })), undefined);
    assert.equal(lib.lookupPrinting(moverPhotoPrinting({ tcgplayerId: "88067", name: "Pikachu ★", set: "Nintendo Promos", number: "012", printing: "Holofoil" })), undefined);
});

test("a picture whose bytes don't match its digest is refused, and read again next time", async t => {
    let reads = 0;
    const lib = createCatalogLibrary(async () => [row], async () => ++reads === 1 ? blank : asset);
    const server = express().get("/catalog/images/:digest.webp", lib.image).listen(0, "127.0.0.1");
    t.after(() => server.close());
    await once(server, "listening");
    const open = () => fetch("http://127.0.0.1:" + server.address().port + url);
    assert.deepEqual([(await open()).status, (await open()).status], [404, 200]);
});

test("a picture we made serves its printing under any catalog's id, and says it was made", async () => {
    const made = { ...row, catalogId: "tcgdex-neo2-14", name: "Unown [A]", set: "Neo Discovery", number: "14/75", edition: "unlimited", finish: "holo", origin: "made" };
    const lib = createCatalogLibrary(async () => [made], async () => asset);
    await lib.refresh();
    const unown = { ...choice, catalogId: "pkmnprices-9", name: "Unown (A)", set: "Neo Discovery", number: "014/075", finishes: ["holo"], imageEdition: "first-edition" };
    for (const edition of ["unlimited", "any"]) {
        const decorated = referenceForChoice(unown, edition, "any", lib);
        assert.deepEqual(decorated.referenceImage, { url, edition: "unlimited", finish: "holo", made: true });
        assert.equal(catalogPhotosForEdition(decorated, edition, "any")[0], url);
    }
    assert.equal(await photoForPrinting({ ...unown, finish: "holo" }, "unlimited", { library: lib, label: async () => { throw Error("not needed"); } }), url);
    for (const [change, edition] of [[{}, "first-edition"], [{ name: "Unown (B)" }, "unlimited"], [{ number: "14/111" }, "unlimited"], [{ finishes: ["non-holo"] }, "unlimited"]] as const)
        assert.equal(referenceForChoice({ ...unown, ...change }, edition, "any", lib).referenceImage, undefined);
});

test("a replaced picture's old address leads to the one now used for the same printing, and nowhere else", async t => {
    const [old, moved, gone] = ["a", "b", "c"].map(c => c.repeat(64));
    const lib = createCatalogLibrary(async () => [
        { ...row, digest: old, retired: true }, { ...row, digest: moved, catalogId: "tcgdex-base1-50", retired: true },
        { ...row, digest: gone, edition: "unlimited", retired: true }, { ...row, retired: false },
        { ...row, digest: "d".repeat(64), catalogId: "tcgplayer-123", retired: true },
    ], async () => asset);
    const server = express().get("/catalog/images/:digest.webp", lib.image).listen(0, "127.0.0.1");
    t.after(() => server.close());
    await once(server, "listening");
    const open = (hash: string, redirect: RequestRedirect = "follow") =>
        fetch("http://127.0.0.1:" + server.address().port + "/catalog/images/" + hash + ".webp", { redirect });
    for (const hash of [old, moved]) {
        const sent = await open(hash, "manual");
        assert.deepEqual([sent.status, sent.headers.get("location"), sent.headers.get("cache-control")], [302, url, "no-store"]);
        assert.deepEqual(Buffer.from(await (await open(hash)).arrayBuffer()), asset);
    }
    // Hidden with nothing in its place: another edition's picture never stands in.
    assert.equal((await open(gone)).status, 404);
    assert.equal((await open("d".repeat(64), "manual")).status, 404, "no redirect from a retired variant to a generic scan");
    assert.equal(referenceForChoice(choice, "first-edition", "non-holo", lib).referenceImage?.url, url);
});
