import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { cornersHidden, withoutCorners } from "../../server/search/cropped-photos.ts";
import type { ConditionAssessment } from "../../shared/listing-review.ts";

const YELLOW = "#f2cf3a", BLUE = "#2b3a86";
/** A card with rounded corners and a printed border, `margin` pixels inside the photo. A negative margin cuts the photo inside the card. */
async function photo(border: string, margin: number, mat = "#5b4632", width = 630, height = 880) {
    const card = `<rect x="${margin}" y="${margin}" width="${width - 2 * margin}" height="${height - 2 * margin}" rx="30" fill="${border}"/>`;
    const art = `<rect x="${margin + 45}" y="${margin + 45}" width="${width - 2 * margin - 90}" height="${height - 2 * margin - 90}" fill="#c9b8d8"/>`;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${mat}"/>${card}${art}</svg>`;
    return "data:image/jpeg;base64," + (await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer()).toString("base64");
}

test("a front and back cut inside the card's border hide its corners", async () => {
    const front = await photo(YELLOW, -15), back = await photo(BLUE, -15);
    assert.equal(await cornersHidden([front, back]), true);
    assert.equal(await cornersHidden([back, front]), true);
});

/** A card with art up to its edge, cut inside the card by `cut` pixels, or lying on a background when that is negative. */
async function fullArt(cut: number, mat = "#5b4632", width = 630, height = 880) {
    const colors = ["#e4572e", "#2e86ab", "#f6e27f", "#5b8c5a", "#8e44ad", "#f4f4f4", "#1b1b3a"], size = 90, wide = width + 2 * cut, tall = height + 2 * cut;
    const tiles = Array.from({ length: 12 * 9 }, (_, i) => `<rect x="${i % 9 * size}" y="${Math.floor(i / 9) * size}" width="${size}" height="${size}" fill="${colors[(i * 5 + Math.floor(i / 9) * 3) % 7]}"/>`).join("");
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="${mat}"/><clipPath id="c"><rect width="${wide}" height="${tall}" rx="30"/></clipPath><g transform="translate(${-cut} ${-cut})" clip-path="url(#c)">${tiles}</g></svg>`;
    return "data:image/jpeg;base64," + (await sharp(Buffer.from(svg)).jpeg({ quality: 90 }).toBuffer()).toString("base64");
}

test("a front with art up to its edge counts as cropped too, with a cropped back", async () => {
    // Terapagos ex 170/142, December 25: a 9 from two scans cut inside the card led a cheaper copy that showed all its corners.
    const back = await photo(BLUE, -15);
    assert.equal(await cornersHidden([await fullArt(20), back]), true);
    for (const mat of ["#5b4632", "#ffffff", "#101010"]) for (const cut of [0, -25])
        assert.equal(await cornersHidden([await fullArt(cut, mat), back]), false, `${mat} ${cut}: the front shows its corners`);
    assert.equal(await cornersHidden([await fullArt(20), await photo(BLUE, 20)]), false, "the back shows its edges");
    assert.equal(await cornersHidden([await photo("#d8d8d8", -15), back]), false, "a plain border looks like a plain background");
});

test("photos that show corners on either side, or another view, are left alone", async () => {
    const front = await photo(YELLOW, -15), back = await photo(BLUE, -15);
    // Cut right at the card's outline: the rounded corners and a sliver of background still show.
    assert.equal(await cornersHidden([await photo(YELLOW, 0), await photo(BLUE, 0)]), false);
    assert.equal(await cornersHidden([await photo(YELLOW, 40), await photo(BLUE, 40)]), false);
    assert.equal(await cornersHidden([front, await photo(BLUE, 20)]), false, "the back shows its edges");
    assert.equal(await cornersHidden([front, back, await photo(YELLOW, 60)]), false, "a third photo shows the whole card");
    assert.equal(await cornersHidden([front, front]), false, "no back was seen");
    assert.equal(await cornersHidden([await photo("#d8d8d8", 20, YELLOW), await photo(BLUE, 20)]), false, "a card on a yellow mat");
    assert.equal(await cornersHidden(["data:front.jpg", "data:back.jpg"]), false, "unreadable photos change nothing");
    assert.equal(await cornersHidden([]), false);
});

test("without corners a grade stops at lightly played, never rises, and says nothing about them", () => {
    const seen = (condition: ConditionAssessment["condition"], grade: number | null, summary = "Clean foil. Corners and edges are sharp."): ConditionAssessment => ({ condition, grade, cgcGrade: grade && grade + 0.5, summary, confidence: "medium",
        coverage: { front: true, back: true, surface: true }, findings: (["front", "back", "surface", "corners", "edges"] as const).map(area => ({ area, detail: "Clean " + area, severity: "none-visible" as const, photoIndices: [1] })) });
    const limited = withoutCorners(seen("mint", 9));
    assert.deepEqual([limited.condition, limited.grade, limited.cgcGrade, limited.summary], ["lightly-played", 6, 6.5, "Clean foil."]);
    assert.deepEqual(limited.findings.map(item => item.area), ["front", "back", "surface"]);
    const worn = withoutCorners(seen("moderately-played", 4, "Edges look clean."));
    assert.deepEqual([worn.condition, worn.grade, worn.cgcGrade, worn.summary], ["moderately-played", 4, 4.5, "The photos are cropped inside the card's border."]);
    assert.equal(withoutCorners(seen(null, null)).grade, null);
});
