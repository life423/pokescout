import assert from "node:assert/strict";
import test from "node:test";
import sharp from "sharp";
import { checkAreas, quarters } from "../../server/grading/area-checks.ts";
import type { PhotoRole } from "../../shared/photo-grade.ts";

const photo = async (width: number, height: number, background: string) =>
    `data:image/jpeg;base64,${(await sharp({ create: { width, height, channels: 3, background } }).jpeg().toBuffer()).toString("base64")}`;
const size = async (image: string) => { const { width, height } = await sharp(Buffer.from(image.split(",")[1]!, "base64")).metadata(); return [width, height]; };
const rules = { scale: "SCALE", marks: "MARKS" };
const clean = (photoIndices = [1]) => ({ findings: [{ detail: "Clean.", photoIndices, severity: "none-visible" }] });

test("a card photo is read as four overlapping quarters", async () => {
    const parts = await quarters(await photo(500, 700, "#fff"));
    assert.equal(parts.length, 4);
    for (const part of parts) assert.deepEqual(await size(part), [290, 406]);
});

test("each part of the card is checked on its own, and quarters name the photo they came from", async () => {
    const images = await Promise.all(["#111", "#222", "#333", "#444"].map(color => photo(500, 700, color)));
    const roles: PhotoRole[] = ["front", "back", "close-up", "close-up"];
    const asked: Record<string, { images: string[]; instructions: string; views: { photo: number; shows: string }[] }> = {};
    const checks = await checkAreas({ images, roles, capture: ["front", "back", "corner-top-left", "tilt"].map(kind => ({ kind, issues: [] })) as never }, rules, undefined,
        async request => { const { task, images: views } = JSON.parse(request.prompt); asked[task] = { images: request.images, instructions: request.instructions, views }; return clean(); });
    assert.deepEqual(Object.keys(checks).sort(), ["corners", "edges", "surface"]);
    assert.equal(checks.corners![0]!.area, "corners");
    assert.equal(asked["check-corners"]!.images.length, 9, "eight quarters and the corner close-up, without the tilt photo");
    assert.deepEqual(asked["check-corners"]!.views[4], { photo: 2, shows: "back, top left quarter, enlarged" });
    assert.equal(asked["check-surface"]!.images.length, 4, "the surface compares every whole photo, tilt included");
    assert.ok(asked["check-surface"]!.instructions.includes("MARKS") && !asked["check-edges"]!.instructions.includes("MARKS"));
});

test("a failed or unreadable check is left out, never guessed", async t => {
    t.mock.method(console, "error", () => {});
    const images = await Promise.all(["#111", "#222"].map(color => photo(400, 560, color)));
    const checks = await checkAreas({ images, roles: ["front", "back"] }, rules, undefined, async ({ prompt }) => {
        if (prompt.includes("check-edges")) throw new Error("offline");
        return prompt.includes("check-surface") ? clean([7]) : clean([2]);
    });
    assert.deepEqual(Object.keys(checks), ["corners"]);
});
