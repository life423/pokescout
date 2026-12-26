import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { BOX, first, graded, jpeg, look, mintApp as server, sees } from "../fixtures/mint-app.ts";
import { FINAL_SCHEMA, FINAL_INSTRUCTIONS, LOOKS_INSTRUCTIONS, NOTE_INSTRUCTIONS, safeLooks } from "../../server/grading/mint-check.ts";
import { MAX_MINT_PHOTOS } from "../../server/ai/text.ts";
import { estimateRequestUsd, STAGE_CEILINGS } from "../../server/ai/spending.ts";
import { DUAL_GRADE_CONDITION_INSTRUCTIONS } from "../../server/search/listing-condition.ts";

const CORNERS = ["back-top-left", "back-top-right", "back-bottom-right", "back-bottom-left"];
const added = (ids: string[]) => Object.fromEntries(ids.map(id => [id, jpeg(id)]));
const progress = (extra: object = {}) => ({ at: 9, answers: {}, notes: {}, photos: added(CORNERS), skipped: [], followUps: {}, closed: true, ...extra });

test("the questions leave out the back corners, and lamp photos follow only when a 10 is possible", async () => {
    for (const [answer, ids] of [[first(), ["spot-1", "lamp-left", "lamp-right"]], [{ ...first(), conditionAssessment: graded(8, 8.5).conditionAssessment }, ["spot-1"]]] as const) {
        const app = await server({ answer, looks: [look({ side: "back", frame: "corner", corner: "top-left" }), look(), look({ x: .31 })] });
        try {
            const { body: { id } } = await app.post("", {}), reply = await app.post(`/${id}/looks`, {});
            assert.deepEqual(reply.body.looks.map((item: { id: string }) => item.id), ids);
            assert.ok(!JSON.stringify(app.asked).includes("confidence"));
        } finally { app.close(); }
    }
});

test("nobody is asked to touch, clean or bend a card, or to open a graded case", () => {
    const words = ["Rub the spot with a cloth.", "Wipe the glare off.", "Run your nail along the line.", "Gently press on the corner.", "Clean the card first.", "Take the card out of the PSA slab.", "Bend it slightly.", "Touch the line."];
    for (const text of words) for (const key of ["how", "take", "question"]) assert.equal(safeLooks({ looks: [look({ [key]: text })] }, "looks", "spot", BOX, 8).length, 0, `${key}: ${text}`);
    for (const text of ["Is there a bend line here?", "Is the edge clean and even?", "Does it look pressed in?"]) assert.equal(safeLooks({ looks: [look({ question: text })] }, "looks", "spot", BOX, 8).length, 1, text);
    for (const bad of [look({ x: 4 }), look({ side: "left" }), look({ question: null }), look({ place: "" }), null, 3]) assert.equal(safeLooks({ looks: [bad] }, "looks", "spot", BOX, 8).length, 0);
    for (const text of [LOOKS_INSTRUCTIONS, NOTE_INSTRUCTIONS]) assert.match(text, /Never ask anyone to touch, rub/);
});

test("a finished check earns a 9 on the same grade, uncharged, and the lamp photos a 10", async () => {
    const app = await server({ finals: [count => graded(10, 10, { closeLooks: sees(count) }), count => graded(10, 10, { closeLooks: sees(count) })] });
    try {
        const { body: { id, psa } } = await app.post("", {}), { body: { looks } } = await app.post(`/${id}/looks`, {});
        assert.equal(psa, 8);
        const nine = (await app.post(`/${id}/final`, { looks, progress: progress({ answers: { "spot-1": "no" } }) })).body;
        assert.deepEqual([nine.id, nine.psa, nine.cgc, nine.mint.title, nine.savedToGrades, nine.savedForTraining], [id, 9, 9.5, "It earned a 9", true, true]);
        assert.deepEqual(nine.mint.findings.map((item: any) => [item.place, item.wear, item.more.length]), [["Back corners", false, 3]]);
        const saved = await app.saved(id);
        assert.deepEqual([saved.psa, saved.mint.title], [9, "It earned a 9"]);
        const ten = (await app.post(`/${id}/final`, { looks, progress: progress({ answers: { "spot-1": "no" }, photos: added([...CORNERS, "lamp-left", "lamp-right"]) }) })).body;
        assert.deepEqual([ten.psa, ten.cgc, ten.mint.title], [10, 10, "It's mint"]);
        assert.ok(app.asked.at(-1)!.prompt.lampGuide);
        assert.equal(app.charges(), 1);
        const index = fs.readFileSync(path.join(app.directory, "training", "index.ndjson"), "utf8").trim().split("\n").map(line => JSON.parse(line));
        assert.deepEqual(index.map(entry => entry.closerLookOf ?? null), [null, id, id], "every photo is kept, with the grade it belongs to");
    } finally { app.close(); }
});

test("a skipped or unclear photo, a missing answer or an unfinished check keeps the 8, whatever the AI says", async () => {
    const clean = (count: number) => graded(10, 10, { closeLooks: sees(count) });
    const app = await server({ finals: [clean, clean, clean, count => graded(10, 10, { closeLooks: sees(count, { 1: { sees: "unclear", found: "Blurred" } }) }), count => graded(10, 10, { closeLooks: sees(count - 1) })] });
    try {
        const { body: { id } } = await app.post("", {}), { body: { looks } } = await app.post(`/${id}/looks`, {}), done = { answers: { "spot-1": "no" } };
        for (const sent of [progress({ ...done, photos: added(CORNERS.slice(0, 3)) }), progress(), progress({ ...done, closed: false })])
            assert.deepEqual([(await app.post(`/${id}/final`, { looks, progress: sent })).body].map(result => [result.psa, result.cgc]), [[8, 8.5]]);
        const blurred = (await app.post(`/${id}/final`, { looks, progress: progress(done) })).body;
        assert.deepEqual([blurred.psa, blurred.mint.unclear], [8, ["back-top-right"]]);
        assert.match(blurred.mint.summary, /Take it again/);
        assert.deepEqual((await app.post(`/${id}/final`, { looks, progress: progress(done) })).body.mint.unclear, ["back-bottom-left"], "a photo the AI said nothing about doesn't count");
    } finally { app.close(); }
});

test("a flaw found up close holds the 8 or lowers the grade, and is shown first", async () => {
    const nick = { 3: { sees: "flaw", found: "A small white nick", x: .4, y: .7 } };
    const app = await server({ looks: [], finals: [count => graded(9, 9.5, { closeLooks: sees(count, nick) }), count => graded(6, 6.5, { closeLooks: sees(count, nick) }, "White on the back corners.")] });
    try {
        const { body: { id } } = await app.post("", {}), { body: { looks } } = await app.post(`/${id}/looks`, {});
        const held = (await app.post(`/${id}/final`, { looks, progress: progress() })).body;
        assert.deepEqual([held.psa, held.mint.title, held.mint.summary], [8, "It stays at 8", "Back, bottom left corner: a small white nick. That keeps it from a 9."]);
        assert.deepEqual(held.mint.findings.map((item: any) => [item.look, item.place, item.wear, item.focus]), [["back-bottom-left", "Back, bottom left corner", true, "40% 70%"], ["back-top-left", "The other back corners", false, "50% 22%"]]);
        const lower = (await app.post(`/${id}/final`, { looks, progress: progress() })).body;
        assert.deepEqual([lower.psa, lower.mint.title, (await app.saved(id)).psa], [6, "Not mint", 6]);
        assert.equal((await app.post(`/${id}/final`, { looks, progress: progress() })).status, 502, "an unreadable answer changes nothing");
        assert.equal((await app.saved(id)).psa, 6);
    } finally { app.close(); }
});

test("the result moves in on the spot the final look points to, clean corners too", async () => {
    const app = await server({ looks: [], finals: [count => graded(9, 9.5, { closeLooks: sees(count, { 0: { x: .3, y: .25 }, 3: { sees: "flaw", found: "A small white nick on the curve", x: .4, y: 7 } }) })] });
    try {
        const { body: { id } } = await app.post("", {}), { body: { looks } } = await app.post(`/${id}/looks`, {});
        const { findings } = (await app.post(`/${id}/final`, { looks, progress: progress() })).body.mint;
        assert.deepEqual(findings.map((item: any) => [item.look, item.focus, item.close]), [["back-bottom-left", "50% 78%", undefined], ["back-top-left", "30% 25%", true]], "an impossible point is left out");
    } finally { app.close(); }
});

test("one nick in two photos is listed once, and an unreadable corner isn't called clean", async () => {
    const near = look({ side: "back", x: .12, y: .86, place: "Back, blue border at the bottom left", question: null, ask: "Take a close-up of that corner" });
    const app = await server({ looks: [], note: [near], finals: [count => graded(9, 9.5, { closeLooks: sees(count, { 1: { sees: "unclear" }, 3: { sees: "flaw", found: "Small white nick" }, 4: { sees: "flaw", found: "White nick on corner curve" } }) })] });
    try {
        const { body: { id } } = await app.post("", {}), { body: { looks } } = await app.post(`/${id}/looks`, {});
        const { body: { looks: extra } } = await app.post(`/${id}/note`, { note: "white on the corner", about: null });
        const sent = progress({ notes: { "anything-else": "white on the corner" }, followUps: { "anything-else": extra }, photos: added([...CORNERS, extra[0].id]) });
        const { mint } = (await app.post(`/${id}/final`, { looks, progress: sent })).body;
        assert.deepEqual(mint.findings.map((item: any) => [item.place, item.wear]), [["Back, bottom left corner", true], ["Two back corners", false]]);
    } finally { app.close(); }
});

test("a note is answered with the photos that would show it, and reaches the final look as a report", async () => {
    const app = await server({ finals: [count => graded(9, 9.5, { closeLooks: sees(count) })] });
    try {
        const { body: { id } } = await app.post("", {}), { body: { looks } } = await app.post(`/${id}/looks`, {});
        const { body: { looks: extra } } = await app.post(`/${id}/note`, { note: "a line that catches the light", about: looks[0] });
        assert.deepEqual(extra.map((item: any) => [item.id, item.ask, item.question]), [["spot-1-photo-1", "Take one in bright sun", undefined]]);
        const sent = progress({ notes: { "spot-1": "a line that catches the light" }, followUps: { "spot-1": extra }, photos: added([...CORNERS, "spot-1-photo-1"]) });
        assert.equal((await app.post(`/${id}/final`, { looks, progress: sent })).body.psa, 9);
        const { prompt } = app.asked.at(-1)!;
        assert.equal(prompt.closerLook[0].note, "a line that catches the light");
        assert.deepEqual([prompt.photos.length, prompt.photos[6].asked], [7, "Take one in bright sun"]);
        for (const note of ["", "x".repeat(501), 5]) assert.equal((await app.post(`/${id}/note`, { note })).status, 400);
    } finally { app.close(); }
});

test("a closer look needs this account's own grade, from the same photos, on a loose card at 8 or better", async () => {
    const app = await server();
    try {
        const { body: { id } } = await app.post("", {});
        app.as("user-2");
        assert.equal((await app.post(`/${id}/looks`, {})).status, 404);
        app.as("user-1");
        assert.equal((await app.post("/00000000-0000-4000-8000-000000000001/looks", {})).status, 404);
        const same = progress({ photos: { ...added(CORNERS), [CORNERS[0]!]: app.photos.front } });
        for (const sent of [same, progress({ photos: {} }), progress({ photos: { [CORNERS[0]!]: "https://example.com/a.jpg" } }), progress({ followUps: { "anything-else": [{ id: "back-top-left" }] } })])
            assert.equal((await app.post(`/${id}/final`, { looks: [], progress: sent })).status, 400);
        for (let call = 0; call < 20; call++) assert.equal((await app.post(`/${id}/looks`, {})).status, 200);
        assert.equal((await app.post(`/${id}/looks`, {})).status, 400, "one grade can't be used for endless free AI");
        assert.ok(app.asked.every(item => item.step === "Choose mint photos"));
    } finally { app.close(); }
    for (const answer of [first({ holder: "slab" }), first({ holder: "hard" })]) {
        const cased = await server({ answer });
        try { const { body } = await cased.post("", {}); assert.equal(body.psa, 8); assert.equal((await cased.post(`/${body.id}/looks`, {})).status, 400); assert.equal(cased.asked.length, 0); } finally { cased.close(); }
    }
});

test("the final look uses the same rubric, may drop a mark a close-up disproves, and fits its spending limit", () => {
    assert.ok(FINAL_INSTRUCTIONS.includes(DUAL_GRADE_CONDITION_INSTRUCTIONS));
    assert.match(FINAL_INSTRUCTIONS, /leave it out of the findings, the summary and the grade/);
    assert.ok(Object.keys(FINAL_SCHEMA.properties).indexOf("closeLooks") < Object.keys(FINAL_SCHEMA.properties).indexOf("conditionAssessment"));
    const held = estimateRequestUsd({ model: "gpt-6.2-sol", max_output_tokens: 6500, instructions: FINAL_INSTRUCTIONS, schema: FINAL_SCHEMA, notes: "x".repeat(8000), images: Array.from({ length: MAX_MINT_PHOTOS }, () => "data:image/jpeg;base64,") }, "standard");
    assert.ok(held <= .35 && held * 2 < STAGE_CEILINGS.mint, String(held));
});
