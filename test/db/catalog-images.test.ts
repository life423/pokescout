import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { once } from "node:events";
import express from "express";
import sharp from "sharp";
import { loadSchemaFiles } from "../../server/db/migrate.ts";
import { createCatalogLibrary, referenceForChoice } from "../../server/db/catalog-images.ts";
import { catalogPhotosForEdition, isLibraryImage } from "../../shared/catalog-photo.ts";
import { prepareFront } from "../../scripts/catalog-images.ts";
import { withCatalogPhotoEditions, photoForPrinting } from "../../server/search/catalog-photo-edition.ts";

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
    assert.deepEqual(metadata,{...jpg,width:365,height:500,url});
    assert.equal((await open(path.replace("first-edition","unlimited"))).status,404);
    assert.equal((await open(url.replace(digest,"0".repeat(64)))).status,404);
    assert.equal(reads,0);
    const [one,two]=await Promise.all([open(url),open(url)]);
    assert.equal(one.headers.get("content-type"),"image/webp");
    assert.equal(one.headers.get("x-content-type-options"),"nosniff");
    assert.deepEqual(Buffer.from(await one.arrayBuffer()),asset);
    assert.equal(two.status,200); assert.equal(reads,1);
    now+=300_000;bad=true;
    // The first Find after idle still knows the URL, but bytes require fresh approval.
    assert.equal(referenceForChoice(choice,"first-edition","non-holo",lib).referenceImage?.url,url);
    assert.equal((await open(url)).status,404);
    now+=300_000;active=false;
    assert.equal((await open(path)).status,404);
    assert.equal((await open(url)).status,404);
});
test("unavailable SQL does not delay Find, return a different printing or crash",async()=>{
    const lib=createCatalogLibrary(async()=>{throw Error("SQL offline")},async()=>null);
    await lib.refresh();
    assert.equal(referenceForChoice(choice,"first-edition","non-holo",lib),choice);
});
