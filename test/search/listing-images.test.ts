import assert from "node:assert/strict";
import test from "node:test";
import { loadListingImages, safeListingImageUrl, largerListingImageUrl, LISTING_PHOTO_MAX_BYTES } from "../../server/search/listing-images.ts";
import { sellerImageUrls } from "../../server/ebay/image-urls.ts";

const photoUrl = "https://i.ebayimg.com/images/g/test/s-l1600.jpg";
const jpeg = Buffer.from([255, 216, 255, 224, 0, 0, 0, 0]);
const imageResponse = (bytes = jpeg, type = "image/jpeg", extra: Record<string, string> = {}) => new Response(bytes, { headers: { "Content-Type": type, ...extra } });

test("known low-resolution seller photos use a validated same-image larger rendition with original fallback", async () => {
    const small = photoUrl.replace("1600", "225"), calls: string[] = [];
    const full = await loadListingImages([small], undefined, { fetch: async url => { calls.push(String(url)); return imageResponse(); } });
    assert.deepEqual(calls, [photoUrl]); assert.equal(full[0].url, photoUrl);
    calls.length = 0;
    const fallback = await loadListingImages([small], undefined, { fetch: async url => {
        calls.push(String(url)); return String(url) === photoUrl ? imageResponse(jpeg, "text/html") : imageResponse();
    } });
    assert.deepEqual(calls, [photoUrl, small]); assert.equal(fallback[0].url, small);
    assert.equal(fallback.audit?.failed, 0, "a rendition failure is not a missing seller photo when its original succeeds");
});

test("larger image probes preserve the exact image identity and do not mutate unknown or signed sources", () => {
    assert.equal(largerListingImageUrl(photoUrl.replace("1600", "500")), photoUrl);
    for (const url of [photoUrl, photoUrl.replace("1600", "2400"), photoUrl.replace("1600", "500") + "?token=source",
        "https://i.ebayimg.com/other.jpg", "https://i.ebayimg.com/z/test/$_12.jpg", "https://other.test/images/g/test/s-l225.jpg"])
        assert.equal(largerListingImageUrl(url), null);
    assert.deepEqual(sellerImageUrls([photoUrl.replace("1600", "225"), photoUrl, photoUrl.replace("test", "other"), "https://other.test/photo.jpg"]),
        [photoUrl, photoUrl.replace("test", "other")]);
});

test("eBay listing image loader accepts only HTTPS CDN origins without credentials or alternate ports", () => {
    for (const url of [photoUrl, "https://thumbs.ebayimg.com/card.webp?set_id=1", "https://i.ebayimg.com:443/card.png"])
        assert.ok(safeListingImageUrl(url));
    for (const url of ["http://i.ebayimg.com/card.jpg", "https://ebayimg.com/card.jpg", "https://i.ebayimg.com.evil.test/card.jpg",
        "https://i.ebayimg.com@evil.test/card.jpg", "https://user:password@i.ebayimg.com/card.jpg", "https://i.ebayimg.com:444/card.jpg",
        "https://127.0.0.1/card.jpg", "file:///card.jpg", "data:image/jpeg;base64,/9j/", "not a url"])
        assert.equal(safeListingImageUrl(url), null);
});

test("downloaded JPEG PNG and WebP bytes become immutable ordered inline images", async () => {
    const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0]);
    const webp = Buffer.from("RIFF0000WEBPtest");
    const payloads = [imageResponse(), imageResponse(png, "image/png"), imageResponse(webp, "image/webp")];
    const urls = [photoUrl, photoUrl.replace(".jpg", ".png"), photoUrl.replace(".jpg", ".webp")];
    let count = 0;
    const images = await loadListingImages(urls, undefined, { fetch: async (url, options) => {
        assert.equal(url, urls[count]); assert.equal(options?.redirect, "error");
        assert.equal(options?.method, "GET"); assert.ok(options?.signal);
        return payloads[count++];
    } });
    assert.equal(count, 3);
    assert.deepEqual(images.map(image => image.url), urls);
    assert.equal(images[0].dataUrl, `data:image/jpeg;base64,${jpeg.toString("base64")}`);
    assert.ok(images[1].dataUrl.startsWith("data:image/png;base64,"));
    assert.ok(images[2].dataUrl.startsWith("data:image/webp;base64,"));
});

test("unsafe and excessive images fail before downloading", async () => {
    let calls = 0;
    const dependencies = { fetch: async () => { calls++; return imageResponse(); } };
    for (const urls of [[], [photoUrl, photoUrl, photoUrl, photoUrl], [photoUrl, "https://localhost/test.png"]])
        await assert.rejects(loadListingImages(urls, undefined, dependencies));
    assert.equal(calls, 0);
});

test("expanded reviews retain usable photos after one fails and enforce aggregate payload size", async () => {
    const urls = Array.from({ length: 6 }, (_, index) => photoUrl.replace("/test/", `/test${index}/`));
    const images = await loadListingImages(urls, undefined, { maxImages: 6, tolerateFailures: true, maxTotalBytes: 24,
        fetch: async url => {
            if (String(url).includes("test1")) return new Response(null, { status: 404 });
            const bytes = Buffer.from(jpeg); bytes[7] = Number(String(url).match(/test(\d+)/)?.[1]);
            return imageResponse(bytes);
        } });
    assert.deepEqual(images.map(image => image.url), [urls[0], urls[2], urls[3]]);
    assert.deepEqual(images.audit, { attempted: 6, failed: 1, omitted: 2, duplicates: [] });
    await assert.rejects(loadListingImages(urls, undefined, { maxImages: 101, fetch: async () => imageResponse() }));
});

test("full image loading attempts the entire gallery and exact-byte duplicates do not waste payload or count as failures", async () => {
    const urls = Array.from({ length: 30 }, (_, index) => photoUrl.replace("/test/", `/full${index}/`));
    const images = await loadListingImages(urls, undefined, { maxImages: 100, tolerateFailures: true,
        fetch: async url => {
            const index = Number(String(url).match(/full(\d+)/)?.[1]);
            const bytes = Buffer.from(jpeg); bytes[7] = index === 29 ? 0 : index;
            return imageResponse(bytes);
        } });
    assert.equal(images.length, 29);
    assert.deepEqual(images.audit, { attempted: 30, failed: 0, omitted: 0, duplicates: [{ url: urls[29], duplicateOf: urls[0] }] });
});

test("concurrent photo reads coalesce while a changed public evidence version downloads again", async t => {
    const previous = globalThis.fetch;
    t.after(() => { globalThis.fetch = previous; });
    let calls = 0, release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    globalThis.fetch = async () => { calls++; await gate; return imageResponse(); };
    const url = photoUrl.replace("/test/", "/shared-fixture/");
    const options = { evidenceVersion: "a".repeat(64) };
    const first = loadListingImages([url], undefined, options), second = loadListingImages([url], undefined, options);
    await new Promise(resolve => setImmediate(resolve)); assert.equal(calls, 1);
    release(); const [a, b] = await Promise.all([first, second]); assert.deepEqual(a, b);
    await loadListingImages([url], undefined, options); assert.equal(calls, 1);
    await loadListingImages([url], undefined, { evidenceVersion: "b".repeat(64) }); assert.equal(calls, 2);
});

test("validated larger URL and requested thumbnail share bytes while a new evidence version invalidates both aliases", async t => {
    const previous = globalThis.fetch;
    t.after(() => { globalThis.fetch = previous; });
    const full = photoUrl.replace("/test/", "/validated-memo-alias/"), small = full.replace("1600", "225");
    const calls: string[] = [];
    globalThis.fetch = async url => { calls.push(String(url)); return imageResponse(); };
    const firstVersion = { evidenceVersion: "c".repeat(64) }, changedVersion = { evidenceVersion: "d".repeat(64) };
    const first = await loadListingImages([small], undefined, firstVersion);
    const receipt = await loadListingImages([full], undefined, firstVersion);
    assert.deepEqual(calls, [full]);
    assert.equal(first[0], receipt[0], "Both aliases point to the exact validated byte object");
    await loadListingImages([small], undefined, firstVersion);
    assert.equal(calls.length, 1);
    const changed = await loadListingImages([full], undefined, changedVersion);
    assert.equal(calls.length, 2, "A changed evidence version cannot use the old full-resolution alias");
    assert.notEqual(changed[0], first[0]);
    const changedSmall = await loadListingImages([small], undefined, changedVersion);
    assert.equal(calls.length, 2, "The new validated larger rendition can satisfy its known thumbnail");
    assert.equal(changedSmall[0], changed[0], "The old thumbnail alias is not used for changed evidence");
    const changedReceipt = await loadListingImages([full], undefined, changedVersion);
    assert.equal(calls.length, 2, "The newly validated alias is reusable within its own evidence version");
    assert.equal(changedReceipt[0].url, full);
});

test("a thumbnail fallback never memoizes the unavailable larger URL", async t => {
    const previous = globalThis.fetch;
    t.after(() => { globalThis.fetch = previous; });
    const full = photoUrl.replace("/test/", "/fallback-memo-alias/"), small = full.replace("1600", "225");
    const calls: string[] = []; let fullAvailable = false;
    globalThis.fetch = async url => {
        calls.push(String(url));
        return String(url) === full && !fullAvailable ? new Response(null, { status: 404 }) : imageResponse();
    };
    const options = { evidenceVersion: "e".repeat(64) };
    const fallback = await loadListingImages([small], undefined, options);
    assert.deepEqual(calls, [full, small]); assert.equal(fallback[0].url, small);
    fullAvailable = true;
    const larger = await loadListingImages([full], undefined, options);
    assert.deepEqual(calls, [full, small, full]); assert.equal(larger[0].url, full);
    assert.notEqual(larger[0], fallback[0]);
    const upgraded = await loadListingImages([small], undefined, options);
    assert.equal(upgraded[0], larger[0], "A newly validated larger image supersedes the cached thumbnail fallback");
    assert.equal(calls.length, 3);
});

test("expiration removes both aliases before replacing the validated image", async t => {
    const previous = globalThis.fetch;
    t.after(() => { globalThis.fetch = previous; });
    let now = Date.now(), calls = 0;
    t.mock.method(Date, "now", () => now);
    globalThis.fetch = async () => { calls++; return imageResponse(); };
    const full = photoUrl.replace("/test/", "/expired-memo-alias/"), small = full.replace("1600", "225");
    const options = { evidenceVersion: "f".repeat(64) };
    const old = await loadListingImages([small], undefined, options);
    now += 5 * 60_000 + 1;
    const fresh = await loadListingImages([full], undefined, options);
    const thumbnail = await loadListingImages([small], undefined, options);
    assert.equal(calls, 2);
    assert.notEqual(fresh[0], old[0]);
    assert.equal(thumbnail[0], fresh[0], "An expired thumbnail alias cannot restore the old bytes");
});

test("image loader rejects content type mismatch, redirect failure, empty and oversized bodies", async () => {
    for (const response of [imageResponse(jpeg, "image/png"), imageResponse(jpeg, "text/html"), imageResponse(Buffer.alloc(0)),
        imageResponse(jpeg, "image/jpeg", { "content-length": String(LISTING_PHOTO_MAX_BYTES + 1) }), new Response(null, { status: 302 })])
        await assert.rejects(loadListingImages([photoUrl], undefined, { fetch: async () => response }));
    await assert.rejects(loadListingImages([photoUrl], undefined, { fetch: async (_url, options) => {
        assert.equal(options?.redirect, "error"); throw new TypeError("redirect encountered");
    } }), /could not be downloaded/);
});

test("untrusted Content-Length cannot bypass streaming cap and over-limit streams are cancelled", async () => {
    let cancelled = false;
    const response = new Response(new ReadableStream({
        start(controller) { controller.enqueue(Buffer.alloc(LISTING_PHOTO_MAX_BYTES)); controller.enqueue(Buffer.alloc(1)); },
        cancel() { cancelled = true; },
    }), { headers: { "content-type": "image/jpeg", "content-length": "8" } });
    await assert.rejects(loadListingImages([photoUrl], undefined, { fetch: async () => response }), /size limit/);
    assert.equal(cancelled, true);
});

test("cancellation aborts downloads before the next image and while waiting for image bytes", async () => {
    const aborted = new AbortController(); aborted.abort();
    await assert.rejects(loadListingImages([photoUrl], aborted.signal, { fetch: async () => { throw new Error("must not call"); } }), { name: "AbortError" });
    const active = new AbortController();
    let cancelled = false;
    const reading = Promise.withResolvers<void>();
    const response = new Response(new ReadableStream({
        pull() { reading.resolve(); },
        cancel() { cancelled = true; },
    }, { highWaterMark: 0 }), { headers: { "content-type": "image/jpeg" } });
    const pending = loadListingImages([photoUrl], active.signal, { fetch: async () => response });
    await reading.promise;
    active.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(cancelled, true);
});

test("cancelling while photo authorization is pending prevents the request", async () => {
    const controller = new AbortController();
    let requests = 0;
    const pending = loadListingImages([photoUrl], controller.signal, {
        fetch: async () => { requests++; return imageResponse(); },
    });
    controller.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(requests, 0);
});


test("a transient image download retries once without counting a successful photo as failed", async () => {
    let calls = 0;
    const images = await loadListingImages([photoUrl], undefined, { tolerateFailures: true, fetch: async () => {
        if (++calls === 1) throw new Error("temporary connection reset");
        return imageResponse();
    } });
    assert.equal(calls, 2); assert.equal(images.length, 1); assert.equal(images.audit?.failed, 0);
    calls = 0;
    const unavailable = await loadListingImages([photoUrl], undefined, { tolerateFailures: true, fetch: async () => {
        calls++; throw new Error("still unavailable");
    } });
    assert.equal(calls, 2); assert.equal(unavailable.length, 0); assert.equal(unavailable.audit?.failed, 1);
});

test("a requested smaller rendition reads that width of the same photo and falls back to the listed one", async () => {
    const calls: string[] = [];
    const sized = await loadListingImages([photoUrl], undefined, { rendition: 1000, fetch: async url => { calls.push(String(url)); return imageResponse(); } });
    assert.deepEqual(calls, [photoUrl.replace("s-l1600", "s-l1000")]);
    assert.equal(sized[0]!.url, photoUrl.replace("s-l1600", "s-l1000"));
    calls.length = 0;
    const fallback = await loadListingImages([photoUrl], undefined, { rendition: 1000, fetch: async url => {
        calls.push(String(url)); return String(url).includes("s-l1000") ? new Response(null, { status: 404 }) : imageResponse(); } });
    assert.deepEqual(calls, [photoUrl.replace("s-l1600", "s-l1000"), photoUrl]);
    assert.equal(fallback[0]!.url, photoUrl);
});
