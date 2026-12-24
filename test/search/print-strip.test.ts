import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { citeOriginal, enlargedPrint } from "../../server/search/print-strip.ts";

test("the small print of a front photo is enlarged in two overlapping halves", async () => {
    const photo = await sharp({ create: { width: 800, height: 1100, channels: 3, background: "white" } })
        .composite([{ input: { create: { width: 40, height: 20, channels: 3, background: "black" } }, left: 380, top: 1050 }]).jpeg().toBuffer();
    const halves = await enlargedPrint({ url: "front", dataUrl: `data:image/jpeg;base64,${photo.toString("base64")}` });
    assert.equal(halves.length, 2);
    for (const half of halves) {
        const { data, info } = await sharp(Buffer.from(half.dataUrl.split(",")[1]!, "base64")).greyscale().raw().toBuffer({ resolveWithObject: true });
        assert.ok(Math.max(info.width, info.height) === 1500);
        assert.ok(data.some(value => value < 40), "a mark in the middle is whole in both halves");
    }
    assert.deepEqual(await enlargedPrint({ url: "broken", dataUrl: "data:image/jpeg;base64,/9j/2Q==" }), []);
});

test("a citation of an enlargement names the seller photo it came from", () => {
    const answer = { observations: [{ photoIndex: 4, value: "3" }, { photoIndex: 2 }, { photoIndex: null }], findings: [{ photoIndices: [1, 4, 5] }], grade: 5 };
    assert.deepEqual(citeOriginal(answer, 3, 1), { observations: [{ photoIndex: 1, value: "3" }, { photoIndex: 2 }, { photoIndex: null }], findings: [{ photoIndices: [1] }], grade: 5 });
    assert.deepEqual(citeOriginal({ photoIndex: 9 }, 3, 1), { photoIndex: 9 }, "a photo that was never sent is still refused later");
});
