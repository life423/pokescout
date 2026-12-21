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
