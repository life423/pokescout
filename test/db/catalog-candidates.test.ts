import assert from "node:assert/strict";
import test from "node:test";
import { gapObservation } from "../../server/search/catalog/catalog-photo-gap.ts";
import { matchingFronts, reviewedSource } from "../../scripts/catalog-candidates.ts";
import { createHash } from "node:crypto";

const card={catalogId:"pkmnprices-111",name:"Test",set:"Base Set",number:"005/102",image:"unrelated",seller:"private"};
test("missing reference audit stores only an exact catalog identity including finish",()=>{
    const input={ printing:{...card,edition:"first-edition",finish:"non-holo"},where:"find",reason:"no-source"};
    const a=gapObservation(input);
    assert.equal(a!.table,"catalog_photo_labels");
    assert.deepEqual(JSON.parse(JSON.stringify(a!.data)),{kind:"missing-front",where:"find",reason:"no-source",
        printing:{name:"Test",set:"Base Set",number:"005/102",catalogId:"pkmnprices-111",edition:"first-edition",finish:"non-holo"}});
    assert.notEqual(a!.key,gapObservation({...input,printing:{...input.printing,edition:"shadowless"}})!.key);
    assert.notEqual(a!.key,gapObservation({...input,printing:{...input.printing,finish:"holo"}})!.key);
    assert.notEqual(a!.key,gapObservation({...input,reason:"load-failed"})!.key);
    // One version is one row, whichever screen or catalog missed its picture and however its number is written.
    assert.equal(a!.key,gapObservation({...input,where:"search-choices",shown:"close-up",printing:{...input.printing,catalogId:"base1-5",number:"5/102",set:"Base"}})!.key);
    assert.equal(gapObservation({...input,shown:"outline"})!.data.shown,"outline");
    assert.equal(gapObservation({...input,shown:"photo"}),null);
    assert.equal(gapObservation({...input,where:"other"}),null);
    assert.equal(gapObservation({...input,printing:{...input.printing,catalogId:"bad/id"}}),null);
});
test("offline candidate queue handles both identity shapes but rejects wrong set, number, language or edition hints",()=>{
    const wanted={...card,edition:"first-edition",finish:"non-holo"};
    const legacy={card_name:"Test",set_name:"Base",card_number:"5",language:"English"};
    const candidate={cardName:"Test",setName:"Base Set",cardNumber:"5/102",language:"en",firstEdition:true,finish:"non-holo"};
    const other=[{language:"Japanese"},{cardName:"Other"},{setName:"Base Set 2"},{cardNumber:"5/99"},
        {firstEdition:false},{finish:"holo"},{cardNumber:"5a"}];
    const records=[legacy,candidate,...other.map(v=>({...candidate,...v}))].map((id,i)=>({sha:String(i).repeat(64),identity:JSON.stringify(id)}));
    assert.deepEqual(matchingFronts(wanted,records),["0".repeat(64),"1".repeat(64)]);
    assert.deepEqual(matchingFronts({...wanted,name:"Test (5)",tcgplayerId:"55"},records),["0".repeat(64),"1".repeat(64)]);
});
test("review candidates reject contradictory hints even in mixed import formats",()=>{
    const wanted={...card,edition:"unlimited",finish:"non-holo"};
    const base={name:"Test",set:"Base",number:"5",finish:"non-holo",firstEdition:false};
    const rows=[base,{...base,shadowless:true},{...base,first_edition:true},{...base,edition:"1st Edition"},
        {...base,edition:"Shadowless"},{...base,finish:"Holo"},{...base,language:"French"}]
        .map((id,i)=>({sha:String(i).repeat(64),identity:JSON.stringify(id)}));
    assert.deepEqual(matchingFronts(wanted,rows),["0".repeat(64)]);
    assert.deepEqual(matchingFronts({...wanted,edition:"shadowless"},[rows[1]]),["1".repeat(64)]);
});

test("the CLI can load exactly one approved front from offline storage by digest and rejects substituted data",async()=>{
    const bytes=Buffer.from("front");
    const hash=createHash("sha256").update(bytes).digest("hex");
    const pool={request(){return{input(_name,_type,val){assert.equal(val,hash);return this;},async query(q){
        assert.match(q,/side\s*=\s*'front'/); return {recordset:[{path:`training/${hash}.jpg`}]};
    }}}};
    assert.deepEqual(await reviewedSource(pool,hash,async path=>{assert.equal(path,`training/${hash}.jpg`);return bytes;}),bytes);
    await assert.rejects(reviewedSource(pool,hash,async()=>Buffer.from("different")),/hash/);
    await assert.rejects(reviewedSource(pool,""),/hash/);
});

test("a grading scan uses its subject, set, number and explicit edition before becoming a review candidate", () => {
    const wanted = { name:"Dark Blastoise", set:"Team Rocket", number:"20/82", edition:"first-edition" };
    const fields = { card_name:"2000 POKEMON ROCKET #20 DARK BLASTOISE 1ST EDITION", subject:"DARK BLASTOISE", brand:"POKEMON ROCKET", card_number:"20" };
    const entry = (id, i) => ({ sha:String(i).repeat(64), collection:"grading-tcg", identity:JSON.stringify(id) });
    const rows = [entry(fields,1),entry({...fields,brand:"POKEMON JAPANESE ROCKET"},2),
        entry({...fields,card_number:"3"},3),entry({...fields,subject:"BLASTOISE"},4)];
    assert.deepEqual(matchingFronts(wanted,rows), ["1".repeat(64)]);
    assert.deepEqual(matchingFronts({...wanted,edition:"unlimited"},rows), []);
});
