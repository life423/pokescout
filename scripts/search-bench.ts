// Offline search benchmark: the real server code against made-up eBay and OpenAI replies.
// Nothing leaves this computer and nothing is paid. Usage:
//   node --import tsx scripts/search-bench.ts [--storage-ms 12] [--listings 290] [--window-ms 75000] [--match 0.35] [--clean 0.2]
// --storage-ms adds a delay to every file operation, like the hosted app's network share.
// --match is the share of listings that show the right card, --clean the share of those that are near mint.
import fsPromises from "node:fs/promises";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { parseArgs } from "node:util";
import { AsyncLocalStorage } from "node:async_hooks";
import sharp from "sharp";
import { createLimiter } from "../server/lib/concurrency.ts";

const { values: args } = parseArgs({ options: { "storage-ms": { type: "string", default: "0" }, "storage-slots": { type: "string", default: "16" }, listings: { type: "string", default: "290" },
    "window-ms": { type: "string" }, "stack-top": { type: "string", default: "0" }, match: { type: "string", default: "0.35" }, clean: { type: "string", default: "0" }, "at-once": { type: "string", default: "1" }, rounds: { type: "string", default: "1" }, "photo-kb": { type: "string", default: "330" }, photos: { type: "string", default: "5" }, verbose: { type: "boolean", default: false } } });
const storageMs = Number(args["storage-ms"]), total = Number(args.listings), share = Number(args.match), clean = Number(args.clean);
const directory = fs.mkdtempSync(path.join(os.tmpdir(), "pokescout-bench-"));
Object.assign(process.env, { POKEMON_FLIPPER_DATA_DIR: directory, POKEMON_FLIPPER_STORAGE: "file", OPENAI_API_KEY: "offline", OPENAI_TEXT_MODEL: "gpt-6-luna",
    EBAY_CLIENT_ID: `offline-${randomUUID()}`, EBAY_CLIENT_SECRET: "offline", EBAY_SHIP_TO_ZIP: "10001", POKESCOUT_REPLAY: "off", NODE_TEST_CONTEXT: "child-v8" });
for (const name of ["POKESCOUT_SQL_SERVER", "POKESCOUT_SQL_DATABASE", "PKMNPRICES_API_KEY", "POKESCOUT_AI_TIER"]) delete process.env[name];

// Node runs only this many file operations at a time (UV_THREADPOOL_SIZE); the rest wait their turn.
const slot = createLimiter(Number(args["storage-slots"]));
const operations: Record<string, number> = {}, callers = new Map<string, number>();
if (storageMs) for (const name of ["readFile", "writeFile", "rename", "unlink", "mkdir", "stat", "rm", "appendFile", "open", "readdir"] as const) {
    const original = (fsPromises[name] as (...values: unknown[]) => Promise<unknown>).bind(fsPromises);
    (fsPromises as unknown as Record<string, unknown>)[name] = async (...values: unknown[]) => {
        operations[name] = (operations[name] ?? 0) + 1;
        if (Number(args["stack-top"])) {
            const from = `${name} ${new Error().stack!.split("\n").slice(2, 6).map(line => /(?:at )(?:async )?(\S+).*?([\w-]+\.ts:\d+)/.exec(line)?.slice(1).join("@") ?? "").join(" < ")}`;
            callers.set(from, (callers.get(from) ?? 0) + 1);
        }
        await slot(() => delay(storageMs * (0.7 + Math.random() * 0.6)));
        return original(...values);
    };
}

// Real JPEGs, so decoding them costs what it does live. Zeros after the picture bring each to its size.
const picture = async (width: number, kb: number) => {
    const height = Math.round(width * 4 / 3), noise = randomBytes(24 * 32 * 3);
    const file = await sharp(noise, { raw: { width: 24, height: 32, channels: 3 } }).resize(width, height).jpeg({ quality: 85 }).toBuffer();
    return Buffer.concat([file, Buffer.alloc(Math.max(64, kb * 1024 - file.length))]);
};
const photo = await picture(500, 60), large = await picture(1200, Number(args["photo-kb"]));
// Each search gets listings of its own, so none is answered from another's saved checks.
const searching = new AsyncLocalStorage<number>();
let peak = { rss: 0, heapUsed: 0, external: 0 };
setInterval(() => { const now = process.memoryUsage(); if (now.rss > peak.rss) peak = { rss: now.rss, heapUsed: now.heapUsed, external: now.external }; }, 50).unref();
const jpeg = (url: string) => {
    const bytes = Buffer.from(/s-l500\./.test(url) ? photo : large);
    bytes.write(url.slice(-60), bytes.length - 60); // Each address has its own bytes.
    return new Response(bytes, { headers: { "content-type": "image/jpeg" } });
};
const id = (n: number) => `v1|${120000000000 + n}|0`;
const matching = (n: number) => (n * 7919) % 1000 < share * 1000;
const item = (n: number) => ({ itemId: id(n), title: `Mewtwo 10/102 Base Set Unlimited Holo Pokemon ${n}`, itemWebUrl: `https://www.ebay.com/itm/${120000000000 + n}`,
    price: { value: (20 + n * 0.7).toFixed(2), currency: "USD" }, buyingOptions: ["FIXED_PRICE"], condition: "Ungraded", conditionId: "4000",
    shippingOptions: [{ shippingCostType: "FIXED", shippingCost: { value: "4.00", currency: "USD" } }],
    seller: { username: `seller${n}`, feedbackPercentage: "99.8", feedbackScore: 500 },
    image: { imageUrl: `https://i.ebayimg.com/images/g/a${n}/s-l225.jpg` },
    additionalImages: Array.from({ length: Number(args.photos) - 1 }, (_, k) => ({ imageUrl: `https://i.ebayimg.com/images/g/b${n}x${k}/s-l225.jpg` })) });
const absent = (feature: string, evidence: string) => ({ feature, value: "absent", photoIndices: [1], evidence });
const present = (feature: string, evidence: string) => ({ feature, value: "present", photoIndices: [1], evidence });
const identity = (right: boolean) => ({ observations: [
    { field: "name", value: right ? "Mewtwo" : "Charizard", source: "photo", photoIndex: 1, evidence: "Printed name." },
    { field: "number", value: right ? "10/102" : "4/102", source: "photo", photoIndex: 1, evidence: "Printed number." },
    { field: "language", value: "English", source: "photo", photoIndex: 1, evidence: "Attack text is English." },
    { field: "finish", value: "holo", source: "photo", photoIndex: 1, evidence: "Foil artwork." },
], issues: [], unreadableFields: ["set", "year", "grader", "grade", "edition"], printingAssessment: { release: "original-base-set", edition: "unlimited", confidence: "high", observations: [
    absent("anniversary-mark", "The clear complete front has no anniversary logo."), absent("expansion-symbol", "The unobstructed expansion-symbol region is blank."),
    present("copyright-line", "The copyright strip reads 1999 Wizards."), absent("edition-stamp", "The clear edition-stamp region has no first-edition stamp."),
    present("artwork-shadow", "A drop shadow is visible around the artwork frame."), present("front-layout", "The complete front shows the original English Base Set layout.") ] } });
const fullIdentity = identity(true);
fullIdentity.printingAssessment.observations.push(absent("variant-stamp", "No added stamp anywhere on the clear front."));
const assessment = { condition: "lightly-played", grade: 6, cgcGrade: 6, confidence: "medium", summary: "Clean front with slight back edge wear.",
    coverage: { front: true, back: true, surface: true }, findings: [
        { area: "front", detail: "Front is clear and intact.", photoIndices: [1], severity: "none-visible" },
        { area: "back", detail: "Back has slight edge whitening.", photoIndices: [2], severity: "minor" },
        { area: "surface", detail: "Angled view shows no major surface damage.", photoIndices: [3], severity: "none-visible" } ] };
// With --clean 0.2, one copy in five is near mint, as far as the full check can tell.
const nearMint = { ...assessment, condition: "near-mint", grade: 7, cgcGrade: 7.5, summary: "Clean front and back.",
    findings: assessment.findings.map(finding => ({ ...finding, severity: "none-visible", ...(finding.area === "back" && { detail: "Back is clear and intact." }) })) };
// The stronger AI sees the front as photo 1 and the back as photo 2.
const strong = { ...nearMint, findings: (["front", "back", "corners", "edges", "surface"] as const).map(area => ({ area, detail: `The ${area} looks clean.`, severity: "none-visible", photoIndices: [area === "back" ? 2 : 1] })) };
const calls: Record<string, number> = {};
const answer = (value: unknown, input: number, output: number, cached = 0) => Response.json({ id: randomUUID(), status: "completed", service_tier: "default",
    output: [{ content: [{ type: "output_text", text: JSON.stringify(value) }] }],
    usage: { input_tokens: input, output_tokens: output, input_tokens_details: { cached_tokens: cached, cache_write_tokens: 0 } } });
globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input instanceof Request ? input.url : input)), where = url.hostname + url.pathname;
    const count = (name: string) => { calls[name] = (calls[name] ?? 0) + 1; };
    if (url.hostname.endsWith("ebayimg.com")) { count("photos"); await delay(60 + Math.random() * 60); return jpeg(url.href); }
    if (where.endsWith("/oauth2/token")) return Response.json({ access_token: "offline", expires_in: 7200, token_type: "Application Access Token" });
    if (where.includes("/rate_limit")) return Response.json({ rateLimits: [{ apiName: "Browse", resources: ["buy.browse"].map(name => ({ name,
        rates: [{ timeWindow: 86400, limit: 5000, count: 0, remaining: 5000, reset: new Date(Date.now() + 3600000).toISOString() }] })) }] });
    if (where.includes("/item_summary/search")) {
        count("eBay pages"); await delay(600);
        const offset = Number(url.searchParams.get("offset") ?? 0);
        return Response.json({ total, itemSummaries: Array.from({ length: Math.min(200, Math.max(0, total - offset)) }, (_, i) => item((searching.getStore() ?? 0) * 100_000 + offset + i)) });
    }
    if (where.endsWith("/responses/input_tokens")) { await delay(260); return Response.json({ object: "response.input_tokens", input_tokens: String(init!.body).includes("listing_full_assessment") ? 9600 : 3240 }); }
    if (where.endsWith("/v1/responses")) {
        const sent = Buffer.from(init!.body as string); // As a real request does, keep the bytes until the reply.
        const near = (mark: string) => { const at = sent.indexOf(mark); return at < 0 ? "" : sent.toString("utf8", at, at + 80); };
        const step = /"app_step":"([^"]+)"/.exec(near('"app_step":"'))![1]!;
        count(step);
        const listing = Number(/v1\|(\d+)\|0/.exec(near("v1|"))?.[1] ?? 0) - 120000000000;
        // Medians and spread measured on December 22 and 23.
        if (step === "Confirm listing identity") { await delay(2400 + Math.random() * 1400); return answer(identity(matching(listing)), 3240, 420, 2850); }
        if (step === "Review listing condition") { await delay(7900 + Math.random() * 4200); sent.fill(0, 0, 1); return answer({ identityReading: fullIdentity, conditionAssessment: (listing * 6151) % 1000 < clean * 1000 ? nearMint : assessment, identityConcerns: [] }, 9600, 1320, 5000); }
        if (step === "Grade card photo") { await delay(5500 + Math.random() * 4000); return answer({ photoCheck: { usable: true, problems: [], retakePhoto: null, advice: "" },
            card: { name: "Mewtwo", number: "10/102", set: "Base Set" }, conditionAssessment: strong }, 3000, 600); }
        await delay(5000);
        return Response.json({ error: { message: "offline" } }, { status: 500 });
    }
    return Response.json({ message: "offline" }, { status: 404 });
}) as typeof fetch;

const log = console.info;
if (!args.verbose) { console.info = () => {}; console.log = () => {}; console.warn = () => {}; console.error = () => {}; }
const { aiSpending } = await import("../server/ai/spending.ts");
const { createSearchRuns } = await import("../server/search/search-run.ts");
await aiSpending.configure({ paused: false, perSearchCapUsd: null });
const runs = createSearchRuns({ recordings: null, replay: () => "off", record: () => false,
    ...(args["window-ms"] && { reviewTimeMs: Number(args["window-ms"]) }) });
if (!args.verbose) console.info = (label?: unknown, value?: unknown) => {
    if (label === "search-timing-ms") log(JSON.stringify(JSON.parse(String(value)), null, 1));
};
const megabytes = (usage: object) => Object.fromEntries(Object.entries(usage).map(([name, bytes]) => [name, Math.round(bytes / 2 ** 20)]));
let next = 0;
for (let round = 1; round <= Number(args.rounds); round++) {
    const searchIds = await Promise.all(Array.from({ length: Number(args["at-once"]) }, () => searching.run(next++, async () => {
        const searchId = randomUUID();
        await runs.start(searchId, { kind: "new", criteria: { name: "Mewtwo", number: "10/102", set: "Base Set", year: 1999, finish: "holo", edition: "unlimited", condition: "any", grader: "raw" } });
        await new Promise<void>(resolve => { const watching = runs.watch(searchId, () => {}); void watching!.done.then(() => setTimeout(resolve, 50)); });
        return searchId;
    })));
    const spent = await Promise.all(searchIds.map(async id => (await aiSpending.summary(id)).settledUsd));
    // With --expose-gc, what is still held after a full clean-up shows whether memory leaks from search to search.
    await delay(500); (globalThis as { gc?: () => void }).gc?.();
    log({ round, storageMs, listings: total, calls, operations, peakMb: megabytes(peak), afterMb: megabytes(process.memoryUsage()), spent });
}
for (const [from, count] of [...callers].sort((a, b) => b[1] - a[1]).slice(0, Number(args["stack-top"]))) log(count, from);
fs.rmSync(directory, { recursive: true, force: true });
process.exit(0);
