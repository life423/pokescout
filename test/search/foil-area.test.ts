import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { foilFinish, foilInArtwork, plainCard, soldInBothFoils, soldPlainOrReverse } from "../../server/search/foil-area.ts";
import { reverseIsOnlyFoil } from "../../shared/sets.ts";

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
    for (const [artwork, surround] of [["yes", "yes"], ["no", "no"], ["unsure", "yes"], ["yes", "unsure"]] as const) assert.equal(await read(artwork, surround), null);
    assert.equal(soldInBothFoils({ set: "Expedition Base Set", finishes: ["non-holo", "reverse-holo"] }), false);
    assert.equal(soldInBothFoils({ set: "Expedition Base Set", finishes: ["holo", "reverse-holo"] }), true);
    assert.equal(soldInBothFoils({ set: "FireRed & LeafGreen", finishes: ["holo", "reverse-holo"] }), false, "its reverse holos have foil in the artwork too");
    assert.equal(soldInBothFoils(undefined), false);
});

test("only a front that plainly has no pattern is the ordinary card of a pair", async () => {
    const photo = `data:image/jpeg;base64,${(await sharp({ create: { width: 500, height: 700, channels: 3, background: "#eee" } }).jpeg().toBuffer()).toString("base64")}`;
    const read = (card: unknown) => plainCard("front.jpg", undefined, { images: (async () => [{ url: "front.jpg", dataUrl: photo }]) as never, read: (async () => card === null ? null : { seen: "", card }) as never });
    assert.equal(await read("plain"), true);
    assert.equal(await read("patterned"), false);
    for (const answer of ["unsure", undefined, null]) assert.equal(await read(answer), null);
    assert.equal(soldPlainOrReverse({ set: "SV: Scarlet & Violet 151", finishes: ["reverse-holo", "non-holo"] }), true);
    for (const finishes of [["holo", "reverse-holo"], ["holo", "reverse-holo", "non-holo"], ["non-holo"]] as const) assert.equal(soldPlainOrReverse({ set: "SV: Scarlet & Violet 151", finishes: [...finishes] }), false);
    assert.equal(soldPlainOrReverse({ set: "151", finishes: ["reverse-holo", "non-holo"] }), true, "TCGdex's name for Scarlet & Violet 151");
    assert.equal(soldPlainOrReverse({ set: "FireRed & LeafGreen", finishes: ["reverse-holo", "non-holo"] }), false);
    assert.equal(soldPlainOrReverse(undefined), false);
});

test("the foil in the artwork settles a FireRed & LeafGreen pair, whatever the rest of the card looks like", async () => {
    const photo = `data:image/jpeg;base64,${(await sharp({ create: { width: 500, height: 700, channels: 3, background: "#fd3" } }).jpeg().toBuffer()).toString("base64")}`;
    const read = (artwork: string, surround: string) => foilInArtwork("front.jpg", undefined, { images: (async () => [{ url: "front.jpg", dataUrl: photo }]) as never, read: (async () => ({ artwork: { seen: "", foil: artwork }, surround: { seen: "", foil: surround } })) as never });
    for (const surround of ["yes", "no", "unsure"]) assert.deepEqual([await read("yes", surround), await read("no", surround), await read("unsure", surround)], [true, false, null]);
    for (const set of ["FireRed & LeafGreen", "EX FireRed & LeafGreen"]) assert.deepEqual([18, 74, 103].map(number => reverseIsOnlyFoil(set, number)), [true, true, true]);
    // Its rares were sold as a holo too, 32 and 104 as a holo in place of a reverse holo.
    assert.deepEqual([3, 17, 32, 104, 116, null].map(number => reverseIsOnlyFoil("FireRed & LeafGreen", number)), [false, false, false, false, false, false]);
    assert.equal(reverseIsOnlyFoil("Emerald", 74), false);
});
