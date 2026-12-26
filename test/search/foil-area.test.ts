import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { foilFinish, soldInBothFoils, soldPlainToo } from "../../server/search/foil-area.ts";

test("only foil seen in one area and not the other names a finish", async () => {
    const photo = `data:image/jpeg;base64,${(await sharp({ create: { width: 500, height: 700, channels: 3, background: "#c33" } }).jpeg().toBuffer()).toString("base64")}`;
    const sizes: [number, number][] = [];
    const read = (artwork: string, surround: string) => foilFinish("front.jpg", undefined, { images: (async () => [{ url: "front.jpg", dataUrl: photo }]) as never, read: (async ({ images }: { images: string[] }) => {
        for (const image of images) { const { width, height } = await sharp(Buffer.from(image.split(",")[1]!, "base64")).metadata(); sizes.push([width, height]); }
        return { artwork: { seen: "", foil: artwork }, surround: { seen: "", foil: surround } };
    }) as never });
    assert.equal(await read("yes", "no"), "holo");
    assert.deepEqual(sizes[0], [500, 700]);
    assert.ok(sizes[1]![0] > 1200 && sizes[2]![0] > 1200, "both parts are enlarged");
    assert.equal(await read("no", "yes"), "reverse-holo");
    assert.equal(await read("no", "no"), "non-holo");
    for (const [artwork, surround] of [["yes", "yes"], ["no", "unsure"], ["unsure", "no"], ["unsure", "yes"], ["yes", "unsure"]] as const) assert.equal(await read(artwork, surround), null);
    assert.equal(soldInBothFoils({ finishes: ["non-holo", "reverse-holo"] }), false);
    assert.equal(soldInBothFoils({ finishes: ["holo", "reverse-holo"] }), true);
    assert.equal(soldInBothFoils(undefined), false);
    assert.equal(soldPlainToo({ finishes: ["reverse-holo", "non-holo"] }, "reverse-holo"), true);
    assert.equal(soldPlainToo({ finishes: ["holo", "reverse-holo"] }, "reverse-holo"), false);
    assert.equal(soldPlainToo({ finishes: ["holo", "non-holo"] }, "holo"), false);
    assert.equal(soldPlainToo(undefined, "reverse-holo"), false);
});
