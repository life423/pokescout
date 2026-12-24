import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { readCache, writeCache } from "../../server/lib/cache.ts";
import { checkStampShape, readPhoto, type PhotoReading } from "../../server/search/catalog/catalog-photo-edition.ts";
import { stampInk, stampMatch } from "../../server/search/catalog/edition-stamp.ts";

// Every card here is drawn: no catalog picture belongs in this repository.
const POKEMON = [.073, .557], TRAINER = [.202, .915], ENERGY = [.875, .085];
interface Drawing { width?: number; at?: number[]; radius?: number; paper?: string; ink?: number; extra?: string }
async function drawCard({ width = 600, at, radius = .0162, paper = "#7fb6d9", ink = 25, extra = "" }: Drawing = {}) {
    const height = Math.round(width * 1.375), size = radius * width;
    const card = sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 600 825">
        <rect width="600" height="825" fill="#f2cf1d"/><rect x="26" y="26" width="548" height="773" fill="${paper}"/>
        <rect x="64" y="92" width="472" height="334" fill="#23305c" stroke="#d8b23a" stroke-width="12"/><rect x="82" y="446" width="436" height="22" fill="#c9a227"/>${extra}</svg>`));
    if (!at) return card.webp({ quality: 85 }).toBuffer();
    const wide = Math.ceil(size * 4.4), pixels = Buffer.alloc(wide * wide * 4), parts = 4;
    for (let y = 0; y < wide; y++) for (let x = 0; x < wide; x++) {
        let covered = 0;
        for (let j = 0; j < parts; j++) for (let i = 0; i < parts; i++)
            covered += stampInk((x + (i + .5) / parts - wide / 2) / size, (y + (j + .5) / parts - wide / 2) / size);
        pixels.set([ink, ink, ink, Math.round(covered / parts ** 2 * 255)], (y * wide + x) * 4);
    }
    return card.composite([{ input: pixels, raw: { width: wide, height: wide, channels: 4 },
        left: Math.round(at[0]! * width - wide / 2), top: Math.round(at[1]! * height - wide / 2) }]).webp({ quality: 85 }).toBuffer();
}
const reading = (firstEditionStamp: PhotoReading["firstEditionStamp"]): PhotoReading => ({ firstEditionStamp, artworkShadow: "present", copyrightNintendo99: "absent" });

test("a printed stamp is found in each of its three places, large or small, on light or dark paper", async () => {
    for (const drawing of [{ at: POKEMON }, { at: TRAINER, paper: "#d5d5d5" }, { at: ENERGY, paper: "#e8542f" }, { at: POKEMON, width: 320 },
        { at: POKEMON, width: 1200 }, { at: POKEMON, radius: .0175 }, { at: ENERGY, paper: "#5c5a5e" }])
        assert.ok(await stampMatch(await drawCard(drawing)) >= .66, JSON.stringify(drawing));
});

test("a card without the stamp does not match, whatever else is printed there", async () => {
    const symbol = (x: number, y: number) => `<circle cx="${x}" cy="${y}" r="15" fill="#d9d9d9" stroke="#333"/><path d="M${x} ${y - 9}l3 6h7l-5 5 2 7-7-4-7 4 2-7-5-5h7z" fill="#111"/>`;
    for (const extra of ["", symbol(44, 460), symbol(520, 66), `<circle cx="44" cy="460" r="10" fill="#111"/>`,
        `<path d="M40 440h60M40 452h50M40 464h64M40 476h40" stroke="#111" stroke-width="5"/>`])
        assert.ok(await stampMatch(await drawCard({ extra })) < .6, extra || "plain");
    // The stamp counts only where it is printed.
    assert.ok(await stampMatch(await drawCard({ at: [.5, .7] })) < .6);
});

test("the shape overrules only an AI \"no stamp\"", () => {
    assert.equal(checkStampShape(reading("absent"), .7).firstEditionStamp, "present");
    assert.equal(checkStampShape(reading("absent"), .63).firstEditionStamp, "unreadable");
    assert.equal(checkStampShape(reading("absent"), .5).firstEditionStamp, "absent");
    assert.equal(checkStampShape(reading("present"), .2).firstEditionStamp, "present");
    assert.equal(checkStampShape(reading("unreadable"), .9).firstEditionStamp, "unreadable");
});

test("a saved \"no stamp\" is compared once more without asking the AI again", async context => {
    const url = "https://images.example/check-5/", key = process.env.OPENAI_API_KEY;
    delete process.env.OPENAI_API_KEY;
    context.after(() => { if (key !== undefined) process.env.OPENAI_API_KEY = key; });
    const pictures: Record<string, Buffer> = { stamped: await drawCard({ at: POKEMON }), plain: await drawCard() };
    const asked: string[] = [];
    context.mock.method(globalThis, "fetch", async (address: string) => {
        asked.push(address);
        const response = new Response(new Uint8Array(pictures[address.slice(url.length)]!));
        Object.defineProperty(response, "url", { value: address });
        return response;
    });
    for (const name of Object.keys(pictures)) await writeCache(`catalog:photo-edition:v5:${url}${name}`, { reading: reading("absent") });
    assert.equal((await readPhoto(url + "stamped"))?.firstEditionStamp, "present");
    assert.equal((await readPhoto(url + "plain"))?.firstEditionStamp, "absent");
    assert.equal((await readPhoto(url + "stamped"))?.firstEditionStamp, "present");
    assert.deepEqual(asked, [url + "stamped", url + "plain"]);
    assert.deepEqual(await readCache(`catalog:photo-edition:v6:${url}stamped`, Infinity), { reading: reading("present") });
});
