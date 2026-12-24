// Places one timed bid on an eBay SANDBOX auction through the app's own preview, scheduler, bid and results code,
// and saves what was sent and received. It can't reach the live eBay site: every other host is refused below.
//
//   node --import tsx scripts/ebay-review/sandbox-bid-proof.ts <sandbox item number> <max bid> [lead seconds] [output file]
//
// Needs EBAY_SANDBOX_CLIENT_ID, _CLIENT_SECRET and _RUNAME, and a Sandbox buyer already connected in the app
// that uses the same POKEMON_FLIPPER_DATA_DIR. The app itself must not be running on that folder.
import "dotenv/config";
import fs from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import type { AddressInfo } from "node:net";
import express from "express";

const SANDBOX = "api.sandbox.ebay.com";
const [item, max, lead = "30", output = "sandbox-bid-evidence.json"] = process.argv.slice(2);
if (!/^\d{9,15}$/.test(item ?? "") || !(Number(max) > 0)) throw new Error("Give a sandbox item number and a maximum bid.");
if (process.env.EBAY_CLIENT_ID || process.env.EBAY_CLIENT_SECRET) throw new Error("Production eBay keys are loaded. Run this with the Sandbox keys only.");

const events: Record<string, unknown>[] = [];
function log(step: string, detail: Record<string, unknown> = {}) {
    // The buyer connection id is private to this installation.
    const safe = JSON.parse(JSON.stringify(detail, (key, value) => key === "buyerConnectionId" ? "<buyer connection>" : value));
    const event = { at: new Date().toISOString(), step, ...safe };
    events.push(event);
    console.log(JSON.stringify(event));
}

const realFetch = globalThis.fetch;
let apiPort = 0;
globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input));
    if (url.hostname === "127.0.0.1" && Number(url.port) === apiPort) return realFetch(input, init);
    if (url.protocol !== "https:" || url.hostname !== SANDBOX) throw new Error(`Refused a request to ${url.hostname}: this proof only talks to eBay Sandbox.`);
    const signIn = url.pathname.startsWith("/identity/");
    const sentAt = new Date().toISOString();
    const response = await realFetch(input, init);
    const body = signIn ? "<token response not recorded>" : await response.clone().json().catch(() => null);
    const bidding = url.pathname.startsWith("/buy/offer/");
    log("ebay-call", {
        sentAt, request: { method: init?.method ?? "GET", url: url.href, authorization: "<not recorded>",
            ...(init?.method === "POST" && !signIn && { body: JSON.parse(String(init.body)) }) },
        response: { status: response.status, ebayRequestId: response.headers.get("x-ebay-c-request-id") ?? response.headers.get("rlogid"),
            body: signIn || bidding || !response.ok ? body : { itemId: body?.itemId, title: body?.title, itemEndDate: body?.itemEndDate, buyingOptions: body?.buyingOptions,
                bidCount: body?.bidCount, currentBidPrice: body?.currentBidPrice, minimumPriceToBid: body?.minimumPriceToBid } },
    });
    return response;
};

const { startSpendingLease } = await import("../../server/lib/spending-lease.ts");
if (!startSpendingLease()) throw new Error("Another copy of the app is using this data folder.");
const { readSandboxBidding, readSniperQuote, sandboxBuyerId, sniperCapabilities, submitSandboxBid } = await import("../../server/ebay/sniper.ts");
const { createSniperScheduler } = await import("../../server/sniper/scheduler.ts");
const { sniperRoutes } = await import("../../server/sniper/routes.ts");
const { createSnipes } = await import("../../server/snipes/index.ts");
const { localApi } = await import("../../server/lib/local-api.ts");

// Wired exactly as in server/app.ts. Only the owner's Google sign-in is left out.
const scheduler = createSniperScheduler({ sandboxBuyerId, readQuote: readSniperQuote, submitSandbox: submitSandboxBid });
const snipes = createSnipes({ scheduler, readBidding: readSandboxBidding });
const app = express();
app.use("/api", localApi, express.json());
app.use("/api/sniper", sniperRoutes(scheduler, sniperCapabilities, readSniperQuote, () => AbortSignal.timeout(30_000)));
app.use("/api/snipes", snipes.router);
const server = http.createServer(app);
await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
apiPort = (server.address() as AddressInfo).port;
async function call(route: string, body?: unknown) {
    const response = await fetch(`http://127.0.0.1:${apiPort}/api${route}`, { method: body ? "POST" : "GET",
        headers: { "x-pokemon-flipper": "1", "Content-Type": "application/json" }, ...(body !== undefined && { body: JSON.stringify(body) }) });
    const answer: any = await response.json();
    if (!response.ok) { log("app-refused", { route, status: response.status, answer }); await finish(1); }
    return answer;
}
async function finish(code: number) {
    scheduler.stop(); snipes.stop(); server.close();
    await fs.mkdir(path.dirname(path.resolve(output)), { recursive: true });
    await fs.writeFile(output, JSON.stringify({ environment: "eBay Sandbox", host: SANDBOX, events }, null, 2) + "\n");
    process.exit(code);
}

await scheduler.start();
snipes.start();
const url = `https://www.sandbox.ebay.com/itm/${item}`;
const { quote } = await call("/sniper/preview", { url, mode: "sandbox" });
log("previewed", { quote });
const { job } = await call("/sniper", { url, mode: "sandbox", maxBid: Number(max), leadSeconds: Number(lead),
    title: quote.title, endTime: quote.endTime, shipping: quote.shipping, buyerConnectionId: quote.buyerConnectionId });
log("scheduled", { jobId: job.id, status: job.status, maxBid: job.maxBid, leadSeconds: job.leadSeconds, auctionEnds: quote.endTime,
    bidDue: new Date(Date.parse(quote.endTime) - job.leadSeconds * 1000).toISOString() });

// Watch the saved job until its result is in. The scheduler and the results checker do all the work.
let status = job.status, checked = false;
const giveUp = Date.parse(quote.endTime) + 12 * 60_000;
for (;;) {
    await new Promise(resolve => setTimeout(resolve, 500));
    const saved = await call("/snipes");
    const now = saved.jobs.find((entry: { id: string }) => entry.id === job.id);
    if (now.status !== status) { status = now.status; log("job-status", { status, message: now.message, updatedAt: now.updatedAt }); }
    if (status === "SUBMITTED" && !checked && now.quote.buyerConnectionId) {
        checked = true;
        try { log("bidding-after-bid", { bidding: await readSandboxBidding(now.quote.itemId, now.quote.buyerConnectionId, AbortSignal.timeout(15_000)) }); }
        catch (error) { log("bidding-after-bid", { error: (error as Error).message }); }
    }
    const outcome = saved.outcomes.find((entry: { jobId: string }) => entry.jobId === job.id);
    if (outcome) { log("result", { outcome }); await finish(status === "SUBMITTED" ? 0 : 1); }
    if (Date.now() > giveUp) { log("gave-up", { status }); await finish(1); }
}
