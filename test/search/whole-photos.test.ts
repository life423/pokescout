import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { wholePhotos } from "../../server/search/whole-photos.ts";

const picture = async (width: number, height: number) => "data:image/png;base64," + (await sharp({ create: { width, height, channels: 3, background: "#2b3a86" } }).png().toBuffer()).toString("base64");
const listing = (count: number) => Array.from({ length: count }, (_, at) => ({ index: at + 1, url: `${at + 1}.jpg` }));

test("all the photos go out small and numbered, and only photos that were sent can be named", async () => {
    const tall = await picture(360, 500), asked: { images: string[]; prompt: string }[] = [];
    const answer = { photos: [{ photo: 6, shows: "whole-back" }, { photo: 1, shows: "whole-front" }, { photo: 7, shows: "part" }, { photo: 99, shows: "whole-back" }, { photo: 6, shows: "whole-back" }, { photo: "2", shows: "whole-front" }] };
    const whole = await wholePhotos(listing(10), undefined, { images: (async ([url]: string[]) => url === "3.jpg" ? [] : [{ url, dataUrl: tall }]) as never,
        read: async request => { asked.push(request); return answer; } });
    assert.deepEqual(whole, { front: [1], back: [6] });
    assert.equal(asked.length, 1, "one question for the whole listing");
    assert.equal(asked[0]!.prompt, "Photos 1, 2, 4, 5, 6, 7, 8, 9, 10.", "a photo that didn't load is left out");
    const sizes = await Promise.all(asked[0]!.images.map(async image => { const { width, height } = await sharp(Buffer.from(image.split(",")[1]!, "base64")).metadata(); return [width, height]; }));
    assert.deepEqual(sizes, [[1500, 1112], [1500, 556]]);
});

test("a long listing fits on three sheets, and an answer that can't be read names no photo", async () => {
    const tall = await picture(36, 50); let sheets = 0;
    const whole = await wholePhotos(listing(24), undefined, { images: (async ([url]: string[]) => [{ url, dataUrl: tall }]) as never, read: async request => { sheets = request.images.length; return null; } });
    assert.deepEqual([sheets, whole], [3, { front: [], back: [] }]);
    assert.deepEqual(await wholePhotos(listing(3), undefined, { images: (async () => []) as never, read: assert.fail as never }), { front: [], back: [] }, "no photo loaded: nothing is asked");
});
