import assert from "node:assert/strict";
import test from "node:test";
import { loadListingImages, safeListingImageUrl, LISTING_PHOTO_MAX_BYTES } from "../../server/search/listing-images.ts";

const photoUrl = "https://i.ebayimg.com/images/g/test/s-l1600.jpg";
const jpeg = Buffer.from([255, 216, 255, 224, 0, 0, 0, 0]);
const imageResponse = (bytes = jpeg, type = "image/jpeg", extra: Record<string, string> = {}) => new Response(bytes, { headers: { "Content-Type": type, ...extra } });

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
    const response = new Response(new ReadableStream({ cancel() { cancelled = true; } }), { headers: { "content-type": "image/jpeg" } });
    const pending = loadListingImages([photoUrl], active.signal, { fetch: async () => response });
    await Promise.resolve(); active.abort();
    await assert.rejects(pending, { name: "AbortError" });
    assert.equal(cancelled, true);
});
