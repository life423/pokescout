import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { foilFinish, plainCard, reverseByMark, reverseInPhotos, reverseMark, soldInBothFoils, soldPlainOrReverse } from "../../server/search/foil-area.ts";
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

test("an older set's own mark tells its reverse holos", async () => {
    const photo = `data:image/jpeg;base64,${(await sharp({ create: { width: 500, height: 700, channels: 3, background: "#fd3" } }).jpeg().toBuffer()).toString("base64")}`;
    const read = (version: unknown) => reverseByMark("front.jpg", "stamp", undefined, { images: (async () => [{ url: "front.jpg", dataUrl: photo }]) as never, read: (async ({ instructions }: { instructions: string }) => {
        assert.match(instructions, /set's name printed as a logo/);
        return version === null ? null : { seen: "", version };
    }) as never });
    assert.deepEqual([await read("reverse"), await read("ordinary"), await read("unsure"), await read(null)], [true, false, null, null]);
    const pair = { finishes: ["reverse-holo" as const, "non-holo" as const] }, foils = { finishes: ["holo" as const, "reverse-holo" as const] };
    for (const [set, number, card, mark] of [["FireRed & LeafGreen", 74, pair, "symbols"], ["EX FireRed & LeafGreen", 18, undefined, "symbols"], ["FireRed & LeafGreen", 4, foils, null], ["FireRed & LeafGreen", 32, undefined, null],
        ["Emerald", 60, pair, "stamp"], ["EX Holon Phantoms", 78, undefined, "stamp"], ["Deoxys", 1, foils, "stamp"], ["Expedition Base Set", 124, pair, "strips"], ["Skyridge", 84, pair, "strips"], ["Expedition Base Set", 6, foils, null],
        ["Legendary Collection", 86, pair, "fireworks"], ["Legendary Collection", 1, foils, null], ["Ruby & Sapphire", 72, pair, null], ["Jungle", 60, undefined, null], ["", null, undefined, null]] as const) assert.equal(reverseMark(set, number, card as never), mark, `${set} ${number}`);
    // Its rares were sold as a holo too, 32 and 104 as a holo in place of a reverse holo.
    assert.deepEqual([3, 17, 18, 32, 103, 104, null].map(number => reverseIsOnlyFoil("FireRed & LeafGreen", number)), [false, false, true, false, true, false, false]);
    assert.equal(reverseIsOnlyFoil("Emerald", 74), false);
    for (const set of ["Emerald", "Ruby & Sapphire", "FireRed & LeafGreen"]) assert.equal(soldInBothFoils({ set, finishes: ["holo", "reverse-holo"] }), false, "both foils are in the artwork");
});

test("one photo that shows the mark makes a copy the reverse holo, and only a copy that shows it nowhere is ordinary", async () => {
    // Pikachu 74/112, December 26: six real reverse holos were thrown out for a first photo that hid their foil in glare or a flat scan.
    const run = async (...answers: (boolean | null)[]) => {
        const asked: string[] = [], reverse = await reverseInPhotos(answers.map((_, index) => String(index)), async url => { asked.push(url); return answers[Number(url)]!; });
        return [reverse, asked.length];
    };
    assert.deepEqual(await run(false, null, true, false), [true, 3]);
    assert.deepEqual(await run(true, false), [true, 1]);
    assert.deepEqual(await run(false, null), [false, 2]);
    assert.deepEqual(await run(null, null), [null, 2]);
    assert.deepEqual(await run(), [null, 0]);
    assert.deepEqual(await run(false, false, false, false, true), [false, 4], "four photos at most");
});
