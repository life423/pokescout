// Local review page for flagged answer-key labels. Serves on 127.0.0.1 only and
// refuses any other Host header, so it is never reachable from the network.
// Photos are served only from local copies (export-review.ts downloads them once).
import fs from "node:fs/promises";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";
import { AUDIT_CARDS, PHOTO_DIR, type AnswerKeyCard } from "./config.ts";
import { readLabels, writeLabels, type CardLabel } from "./labels.ts";
import { itemNumber, listingIdFor, readSnapshot, type CardSnapshot } from "./snapshot.ts";
import { CONDITION_BANDS, type ConditionBand } from "./winner-rule.ts";
import { STALE_STAMP_REASON } from "./diagnose.ts";

export const BATCH_SIZE = 10, MAX_CANDIDATES = 6, MAX_PHOTOS = 8;

export interface PhotoManifest { item: string; photos: { url: string; file: string; sha256: string; bytes: number; matchesSavedHash: boolean | null }[] }
export const photoManifestFile = (item: string) => path.join(PHOTO_DIR, item, "manifest.json");
export async function readPhotoManifest(item: string): Promise<PhotoManifest | null> {
    try { return JSON.parse(await fs.readFile(photoManifestFile(item), "utf8")) as PhotoManifest; } catch { return null; }
}

const fullAssessment = (row: CardSnapshot["listings"][string]["assessments"][number]) => row.review.mode === "deep" && row.review.reviewStage === "condition" && !!row.review.conditionAssessment;
/** True when no full assessment of this card carries a stamp observation (all saved before the stamp check). */
const staleEvidence = (snapshot: CardSnapshot) => !Object.values(snapshot.listings).some(listing => listing.assessments.some(row =>
    fullAssessment(row) && row.review.printingAssessment?.observations.some(item => item.feature === "variant-stamp")));

/** Flagged cards in review order: scoreable today first, then stale evidence, then inventory-only; audit order within each. */
export async function reviewQueue(): Promise<{ card: AnswerKeyCard; label: CardLabel; group: 0 | 1 | 2 }[]> {
    const labels = await readLabels();
    if (!labels) throw new Error("No labels.json yet. Run npm run answerkey:labels first.");
    const queue = [];
    for (const card of AUDIT_CARDS) {
        const label = labels.cards[card.slug];
        if (!label || label.confidence !== "needs-Andrew") continue;
        const snapshot = await readSnapshot(card);
        const assessed = !!snapshot && snapshot.runs.some(run => run.kind === "assessed");
        queue.push({ card, label, group: (!assessed ? 2 : staleEvidence(snapshot!) ? 1 : 0) as 0 | 1 | 2 });
    }
    return queue.sort((a, b) => a.group - b.group || a.card.audit - b.card.audit);
}

export async function batchCards(batch: number) {
    const queue = await reviewQueue();
    return queue.slice((batch - 1) * BATCH_SIZE, batch * BATCH_SIZE);
}

/** The copies shown for one card: best, ties, then the cheapest other candidates. */
export function shownCandidates(label: CardLabel) {
    const order = (id: string) => id === label.best ? 0 : label.ties.includes(id) ? 1 : 2;
    return [...label.candidates].sort((a, b) => order(a.id) - order(b.id) || (a.delivered ?? Infinity) - (b.delivered ?? Infinity)).slice(0, MAX_CANDIDATES);
}

async function cardView(card: AnswerKeyCard, label: CardLabel, group: number) {
    const snapshot = await readSnapshot(card);
    const candidates = await Promise.all(shownCandidates(label).map(async candidate => {
        const listing = snapshot?.listings[candidate.id];
        const latest = [...(listing?.assessments ?? [])].filter(fullAssessment).sort((a, b) => a.savedAt.localeCompare(b.savedAt)).at(-1);
        const a = latest?.review.conditionAssessment;
        const manifest = await readPhotoManifest(itemNumber(candidate.id));
        return { ...candidate, item: itemNumber(candidate.id), url: `https://www.ebay.com/itm/${itemNumber(candidate.id)}`, title: listing?.title ?? "",
            sellerCondition: listing?.cardCondition ?? null, photoCount: listing?.photos.length ?? 0,
            model: a ? { condition: a.condition, grade: a.grade, cgcGrade: a.cgcGrade ?? null, confidence: a.confidence, summary: a.summary,
                stamp: latest!.review.printingAssessment?.observations.some(item => item.feature === "variant-stamp") ? null : STALE_STAMP_REASON } : null,
            photos: (manifest?.photos ?? []).map(photo => `/photo/${itemNumber(candidate.id)}/${photo.file}`) };
    }));
    return { slug: card.slug, audit: card.audit, name: card.name, number: card.number, set: card.set, group, label, candidates, bands: CONDITION_BANDS };
}

const PAGE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>Answer key review</title><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
body{margin:0;font:16px/1.45 system-ui,sans-serif;background:#111;color:#eee}header{position:sticky;top:0;background:#1c1c1c;padding:12px 20px;border-bottom:1px solid #333;z-index:2}
h1{font-size:22px;margin:0 0 4px}.muted{color:#aaa}.row{display:flex;gap:10px;align-items:center;flex-wrap:wrap}button,select,input{font:inherit;padding:6px 12px;border-radius:6px;border:1px solid #555;background:#222;color:#eee}
button.primary{background:#2f6fde;border-color:#2f6fde}button.on{background:#2a7a3a;border-color:#2a7a3a}main{padding:16px 20px}section{border:1px solid #333;border-radius:10px;margin:0 0 28px;padding:14px}
section.best{border-color:#2f6fde}.photos img{display:block;width:100%;max-width:1600px;height:auto;margin:10px 0;background:#000}.png .photos{display:grid;grid-template-columns:1fr 1fr;gap:10px}.png .photos img{margin:0}
.png header{position:static}.png .controls{display:none}.tag{display:inline-block;padding:1px 8px;border-radius:10px;background:#333;margin-right:6px;font-size:14px}.warn{color:#f3b54a}
</style></head><body><header><div id="head"></div><div class="row controls" id="controls"></div></header><main id="main">Loading…</main>
<script>
const params=new URLSearchParams(location.search),png=params.has("png");if(png)document.body.classList.add("png");
let cards=[],index=Number(params.get("i")||0),state=null;
const esc=s=>String(s??"").replace(/[&<>"]/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;"}[c]));
const money=v=>v==null?"no quoted total":"$"+v.toFixed(2)+" delivered";
async function load(){const card=params.get("card");const r=await fetch(card?"/api/card/"+encodeURIComponent(card):"/api/batch/"+(params.get("batch")||1));const data=await r.json();cards=Array.isArray(data)?data:[data];render();}
function render(){const c=cards[index];if(!c){document.getElementById("main").textContent="No flagged cards in this batch.";return;}
state={best:c.label.best,ties:new Set(c.label.ties),band:c.label.band};
document.getElementById("head").innerHTML='<h1>#'+c.audit+' '+esc(c.name)+' '+esc(c.number)+' '+esc(c.set)+' <span class="muted">('+(index+1)+' of '+cards.length+')</span></h1><div class="muted">'+esc(c.label.reason)+'</div>'+
 (c.label.prohibited.length?'<div class="warn">Never pick: '+c.label.prohibited.map(p=>esc(p.id.split("|")[1])+' ('+esc(p.reason)+')').join(", ")+'</div>':'');
document.getElementById("controls").innerHTML='<button id="prev">Previous</button><button id="next">Next</button><span>Best: <b id="bestv"></b></span><label>Band <select id="band"><option value="">unknown</option>'+c.bands.map(b=>'<option>'+b+'</option>').join("")+'</select></label>'+
 '<input id="other" placeholder="other item number" size="16"><button id="useother">Use as best</button><button id="nobest">No acceptable copy</button><button class="primary" id="save">Save</button><span id="msg" class="muted"></span>';
document.getElementById("main").innerHTML=c.candidates.map(x=>'<section id="s'+x.item+'" class="'+(x.id===state.best?"best":"")+'"><div class="row"><b>'+esc(x.item)+'</b><span>'+money(x.delivered)+'</span>'+
 '<span class="tag">band: '+esc(x.band||"unknown")+(x.bandSource?' ('+esc(x.bandSource)+')':'')+'</span>'+(x.model?'<span class="tag">model: '+esc(x.model.condition)+' '+x.model.grade+'/'+(x.model.cgcGrade??"–")+' '+esc(x.model.confidence)+'</span>':'')+
 (x.sellerCondition?'<span class="tag">seller: '+esc(x.sellerCondition)+'</span>':'')+'<span class="controls"><button data-best="'+esc(x.id)+'">Best</button> <button data-tie="'+esc(x.id)+'">Tie</button></span> <a href="'+x.url+'" target="_blank" rel="noreferrer" style="color:#8ab4ff">eBay</a></div>'+
 '<div>'+esc(x.title)+'</div><div class="muted">'+esc(x.note)+(x.model&&x.model.summary?' · model: '+esc(x.model.summary):'')+'</div>'+
 '<div class="photos">'+(x.photos.length?(png?x.photos.slice(0,4):x.photos).map(p=>'<img src="'+p+'" alt="listing photo">').join(""):'<p class="warn">Photos not downloaded yet ('+x.photoCount+' on eBay). Run npm run answerkey:export -- --batch N.</p>')+'</div></section>').join("");
document.getElementById("band").value=state.band||"";sync();
document.getElementById("prev").onclick=()=>{if(index>0){index--;render();scrollTo(0,0);}};document.getElementById("next").onclick=()=>{if(index<cards.length-1){index++;render();scrollTo(0,0);}};
document.querySelectorAll("[data-best]").forEach(b=>b.onclick=()=>{state.best=b.dataset.best;state.ties.delete(state.best);const x=c.candidates.find(r=>r.id===state.best);if(x&&x.band)state.band=x.band;document.getElementById("band").value=state.band||"";sync();});
document.querySelectorAll("[data-tie]").forEach(b=>b.onclick=()=>{const id=b.dataset.tie;if(id===state.best)return;state.ties.has(id)?state.ties.delete(id):state.ties.add(id);sync();});
document.getElementById("band").onchange=e=>{state.band=e.target.value||null;};
document.getElementById("useother").onclick=()=>{const v=document.getElementById("other").value.trim();if(/^\\d{9,15}$/.test(v)){state.best="v1|"+v+"|0";sync();}else msg("Enter a 9 to 15 digit eBay item number.");};
document.getElementById("nobest").onclick=()=>{state.best=null;state.ties.clear();sync();};
document.getElementById("save").onclick=save;}
function sync(){document.getElementById("bestv").textContent=state.best?state.best.split("|")[1]:"none";document.querySelectorAll("[data-best]").forEach(b=>b.classList.toggle("on",b.dataset.best===state.best));
document.querySelectorAll("[data-tie]").forEach(b=>b.classList.toggle("on",state.ties.has(b.dataset.tie)));document.querySelectorAll("section").forEach(s=>s.classList.toggle("best",state.best&&s.id==="s"+state.best.split("|")[1]));}
function msg(t){document.getElementById("msg").textContent=t;}
async function save(){const c=cards[index];const r=await fetch("/api/label/"+encodeURIComponent(c.slug),{method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({best:state.best,ties:[...state.ties],band:state.band})});
const out=await r.json();if(r.ok){c.label=out;msg("Saved.");}else msg(out.error||"Not saved.");}
load();
</script></body></html>`;

export async function startReviewServer(port = 3077): Promise<{ url: string; close(): Promise<void> }> {
    const app = express();
    app.disable("x-powered-by");
    let allowedHosts: Set<string> = new Set();
    app.use((request, response, next) => {
        // DNS-rebinding guard: only this machine's loopback names reach the page.
        if (!allowedHosts.has(String(request.headers.host ?? ""))) { response.status(403).end(); return; }
        next();
    });
    app.use(express.json({ limit: "16kb" }));
    app.get("/", (_request, response) => { response.type("html").send(PAGE); });
    app.get("/api/batch/:batch", async (request, response, next) => {
        try {
            const batch = Number(request.params.batch);
            if (!Number.isInteger(batch) || batch < 1) { response.status(400).json({ error: "Batch must be 1 or more." }); return; }
            response.json(await Promise.all((await batchCards(batch)).map(row => cardView(row.card, row.label, row.group))));
        } catch (error) { next(error); }
    });
    app.get("/api/card/:slug", async (request, response, next) => {
        try {
            const card = AUDIT_CARDS.find(row => row.slug === request.params.slug);
            const label = card && (await readLabels())?.cards[card.slug];
            if (!card || !label) { response.status(404).json({ error: "Unknown card." }); return; }
            response.json(await cardView(card, label, 0));
        } catch (error) { next(error); }
    });
    app.get("/photo/:item/:file", async (request, response) => {
        const { item, file } = request.params;
        if (!/^\d{9,15}$/.test(item) || !/^\d{2}\.(?:jpg|png|webp)$/.test(file)) { response.status(400).end(); return; }
        response.sendFile(path.join(PHOTO_DIR, item, file), error => { if (error && !response.headersSent) response.status(404).end(); });
    });
    app.post("/api/label/:slug", async (request, response, next) => {
        try {
            if (!request.is("application/json")) { response.status(415).json({ error: "JSON only." }); return; }
            const labels = await readLabels();
            const label = labels?.cards[request.params.slug];
            if (!labels || !label) { response.status(404).json({ error: "Unknown card." }); return; }
            const { best, ties, band } = request.body ?? {};
            const id = (value: unknown) => typeof value === "string" && /^(?:v1\|)?\d{9,15}(?:\|0)?$/.test(value) ? listingIdFor(value.replace(/^v1\||\|0$/g, "")) : null;
            if (best !== null && !id(best)) { response.status(400).json({ error: "Best must be an eBay item number or none." }); return; }
            if (!Array.isArray(ties) || ties.length > 20 || ties.some(tie => !id(tie))) { response.status(400).json({ error: "Ties must be eBay item numbers." }); return; }
            if (band !== null && !CONDITION_BANDS.includes(band)) { response.status(400).json({ error: "Unknown band." }); return; }
            const bestId = best === null ? null : id(best)!;
            const updated: CardLabel = { ...label, best: bestId, ties: [...new Set((ties as string[]).map(tie => id(tie)!))].filter(tie => tie !== bestId),
                band: band as ConditionBand | null, confidence: "sure", source: "Andrew", reviewedAt: new Date().toISOString(),
                reason: bestId ? "Confirmed by Andrew on the review page." : "Andrew found no acceptable copy among the reviewed listings." };
            if (bestId && !updated.candidates.some(row => row.id === bestId))
                updated.candidates = [...updated.candidates, { id: bestId, band: updated.band, bandSource: "Andrew", delivered: null, note: "added by Andrew" }];
            updated.candidates = updated.candidates.map(row => row.id === bestId && updated.band ? { ...row, band: updated.band, bandSource: "Andrew" } : row);
            // Andrew's word makes the photo judgment ground truth only when he kept its best copy.
            if (updated.collector) updated.collector = { ...updated.collector, source: updated.collector.best === bestId ? "human-confirmed" : "ai-provisional" };
            labels.cards[request.params.slug] = updated;
            await writeLabels(labels);
            response.json(updated);
        } catch (error) { next(error); }
    });
    app.use((error: unknown, _request: express.Request, response: express.Response, _next: express.NextFunction) => {
        console.error(error);
        response.status(500).json({ error: error instanceof Error ? error.message : "Review page error." });
    });
    const server = await new Promise<import("node:http").Server>((resolve, reject) => {
        const listening = app.listen(port, "127.0.0.1", () => resolve(listening)).on("error", reject);
    });
    const actual = (server.address() as AddressInfo).port;
    allowedHosts = new Set([`127.0.0.1:${actual}`, `localhost:${actual}`]);
    return { url: `http://127.0.0.1:${actual}`, close: () => new Promise(resolve => server.close(() => resolve())) };
}
