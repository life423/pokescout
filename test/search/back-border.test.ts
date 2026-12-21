import test from "node:test";
import assert from "node:assert/strict";
import sharp from "sharp";
import { backBorderRisk } from "../../server/search/back-border.ts";

async function image(marks = "", width = 500, rotate = 0, paper = "#fff") {
    // The center is deliberately white too. Only cuts into the blue rim count.
    const svg = `<svg width="500" height="640" xmlns="http://www.w3.org/2000/svg">
        <rect width="500" height="640" fill="${paper}"/>
        <g transform="rotate(${rotate} 250 320)">
        <rect x="70" y="70" width="360" height="500" rx="16" fill="#193a90"/>
        <rect x="86" y="86" width="328" height="468" fill="white"/>${marks}</g></svg>`;
    return "data:image/jpeg;base64," + (await sharp(Buffer.from(svg)).resize(width).jpeg({quality:90}).toBuffer()).toString("base64");
}

test("paper outside the blue back, white artwork and rounded corners do not count as lost color", async () => {
    assert.equal(await backBorderRisk(await image()), null);
    assert.equal(await backBorderRisk(await image("", 500, 4)), null);
    assert.equal(await backBorderRisk(await image('<rect x="55" y="240" width="15" height="40" fill="white"/>')), null);
});

test("white notches extending inside the projected edge survive JPEG and tilt", async () => {
    for (const degrees of [0, -3]) {
        const photo = await image('<rect x="64" y="240" width="13" height="14" fill="white"/>', 500, degrees);
        assert.equal(await backBorderRisk(photo), "interrupted");
    }
});

test("an undersized back on white is unresolved, never proof of wear", async () => {
    assert.equal(await backBorderRisk(await image("", 150)), "unresolved");
    assert.equal(await backBorderRisk(await image("", 150, 0, "#111")), null);
    assert.equal(await backBorderRisk("data:image/jpeg;base64,YWJj"), null);
});

test("Bellossom: a yellow front corner cited as the only back cannot verify the blue rim", async () => {
    const svg = '<svg width="500" height="500" xmlns="http://www.w3.org/2000/svg">' +
        '<rect width="500" height="500" fill="#303a50"/>' +
        '<g transform="rotate(4 250 250)"><rect x="90" y="100" width="600" height="800" fill="#ffdc45" rx="20"/>' +
        '<rect x="130" y="140" width="500" height="700" fill="#649766"/></g></svg>';
    const bytes = await sharp(Buffer.from(svg)).jpeg().toBuffer();
    assert.equal(await backBorderRisk("data:image/jpeg;base64," + bytes.toString("base64")), "unresolved");
    // The yellow logo on a real blue back is internal, away from the outline.
    assert.equal(await backBorderRisk(await image('<rect x="115" y="170" width="260" height="80" fill="#ffdc45"/>')), null);
});
