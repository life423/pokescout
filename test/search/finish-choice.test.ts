import assert from "node:assert/strict";
import test from "node:test";
import { withSearchFinish } from "../../server/search/finish-choice.ts";
import { createFinishLookup, resolveCatalog } from "../../server/search/catalog/catalog.ts";

const body = { name: "Espeon", number: "H9/H32", set: "Aquapolis", finish: "any", condition: "any", grader: "raw", preparationId: "kept" };
const finds = (card: object | undefined) => async () => card as any;

test("an ungraded search takes the only finish its card was printed in", async () => {
    assert.deepEqual(await withSearchFinish(body, undefined, finds({ finishes: ["holo"], exclusiveFinish: "holo" })), { ...body, finish: "holo" });
});
test("a card sold in several finishes, or one with incomplete finish flags, asks before the search starts", async () => {
    for (const card of [{ finishes: ["holo", "reverse-holo"] }, { finishes: ["holo"] }])
        await assert.rejects(withSearchFinish(body, undefined, finds(card)), /Choose the card's finish first/);
});
test("other searches go through untouched and without a catalog lookup", async () => {
    const never = async () => { throw new Error("no lookup expected"); };
    for (const change of [{ finish: "holo" }, { set: "" }, { number: "" }, { grader: "PSA", grade: "9" }, { name: "" }]) {
        const request = { ...body, ...change };
        assert.equal(await withSearchFinish(request, undefined, never as any), request);
    }
});
test("H9/H32 finds the e-Card holo the catalog files as H09", async () => {
    const asked: string[] = [];
    const set = { id: "ecard2", name: "Aquapolis", releaseDate: "2003-01-15", cardCount: { official: 147 } };
    const fetch = async (url: string) => {
        asked.push(url);
        if (url.includes("/cards/")) return { id: "ecard2-H09", localId: "H09", name: "Espeon", set, variants: { holo: true, normal: false, reverse: false, wPromo: false }, variants_detailed: [{ type: "holo" }] };
        if (url.includes("/sets/")) return set;
        return new URL(url).searchParams.get("localId") === "H09" ? [{ id: "ecard2-H09", localId: "H09", name: "Espeon" }] : [];
    };
    const lookup = createFinishLookup({ read: async () => null, write: async () => {}, resolve: (query, options) => resolveCatalog(query, { ready: async () => {}, ...options, fetch: fetch as any }) });
    const card = await lookup("Espeon", "H9/H32");
    assert.deepEqual([card?.number, card?.exclusiveFinish], ["H9/H32", "holo"]);
});

test("Find cannot confirm the scanned set and number, so it asks to check the card before finish", async () => {
    const input = { ...body, name: "Clefairy", number: "202/198", set: "Scarlet & Violet—151" };
    await assert.rejects(withSearchFinish(input, undefined, finds(undefined)), /check.*set.*number/i);
});
