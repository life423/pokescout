import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";
import { openPhoto } from "../../scripts/photo-store.ts";
import { photoPage } from "../../scripts/photos.ts";

const bytes = Buffer.from("photo");
const hash = createHash("sha256").update(bytes).digest("hex");
test("a stored photo opens only from its own path and only when the bytes match", async () => {
    assert.deepEqual(await openPhoto(`media/${hash}.jpg`, hash, async () => bytes), bytes);
    await assert.rejects(openPhoto(`media/${hash}.jpg`, hash, async () => Buffer.from("other")), /mismatch/);
    const never = async () => { throw Error("must not load"); };
    for (const path of [null, "", `media/${"0".repeat(64)}.jpg`, `../${hash}.jpg`, `media/${hash}.jpg?x=1`])
        await assert.rejects(openPhoto(path, hash, never), /no stored file/);
});
test("the saved photo page shows details as text", () => {
    const page = photoPage([{ file: `${hash}.jpg`, photo: { sha: hash, path: null, collection: "camera", side: "front", name: "<b>x</b>", item: "123", identity: '{"name":"Pikachu"}' } }]);
    assert.ok(page.includes("Pikachu") && page.includes("eBay 123") && !page.includes("<b>x"));
});
