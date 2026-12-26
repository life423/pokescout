import assert from "node:assert/strict";
import test from "node:test";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { slabAsLabelled } from "../../server/search/graded/slab-evidence.ts";
import { promoWords, setsAgree } from "../../shared/sets.ts";
import { conflicts } from "../../server/search/identity-values.ts";

const SET = "SV: Scarlet & Violet Promo Cards", LABEL = "2023 POKEMON SVP EN #085 PIKACHU/GREY FELT HAT MINT POKEMON X VAN GOGH 9";
const wanted = parseCardSearch({ name: "Pikachu with Grey Felt Hat", number: "085", set: SET, grader: "PSA", grade: "9", finish: "non-holo" });
/** A slab reading with one value changed. */
function read({ set = "SVP EN", number = "085/SVP EN", name = "Pikachu with Grey Felt Hat", finish = "holo", issues = ["special-printing"], logo = "absent", stamp = "absent" } = {}): any {
    return { issues, unreadableFields: ["year"], observations: [["name", name], ["number", number], ["set", set], ["language", "English"], ["finish", finish], ["grader", "PSA"], ["grade", "9"]]
        .map(([field, value]) => ({ field, value, source: "photo", photoIndex: 1, evidence: value })),
        printingAssessment: { release: "other", edition: null, confidence: "high", observations: [["anniversary-mark", logo], ["variant-stamp", stamp]].map(([feature, value]) => ({ feature, value, photoIndices: [1], evidence: "Seen on the front" })) } };
}
const settle = (reading: any, text = LABEL, finish: string | undefined = "non-holo") => slabAsLabelled(reading, [{ photoIndex: 1, text, certificate: null, editionLine: "blank" } as any], wanted, finish);
const value = (reading: any, field: string) => reading.observations.filter((item: any) => item.field === field).map((item: any) => item.value).join();

test("Scarlet & Violet and Mega Evolution promos match however the label writes them", () => {
    for (const written of ["SVP", "SVP EN", "Pokémon SVP EN", "Scarlet & Violet Promo", "Scarlet & Violet Promo (SVP EN)", "SV Black Star Promo", "SVP EN-SV Black Star Promo", "2023 POKEMON SVP EN", "SVP Black Star Promos"]) {
        assert.equal(setsAgree(written, SET), true, written);
        assert.equal(conflicts("set", written, SET), false, written);
    }
    for (const written of ["MEP", "MEP EN", "MEP Black Star Promos", "Mega Evolution Promo"]) assert.equal(setsAgree(written, "ME: Mega Evolution Promo"), true, written);
    for (const [written, set] of [["Promo", SET], ["Black Star Promo", SET], ["Scarlet & Violet", SET], ["MEP EN", SET], ["SWSH Black Star Promo", SET], ["Mega Evolution", "ME: Mega Evolution Promo"], ["Wizards Black Star Promos", SET]] as const)
        assert.equal(setsAgree(written, set), false, `${written} / ${set}`);
    assert.deepEqual([promoWords(SET), promoWords("SM Promos"), promoWords("Jungle")], [["Promo", "SVP"], ["Promo", "SM"], undefined]);
});

test("a slab whose label names the wanted promo isn't turned down for foil or a reprint guess", () => {
    // Pikachu 085, December 25: all 18 PSA 9 slabs were left out.
    for (const change of [{}, { set: "Pokemon x Van Gogh", number: "085/???", issues: [] }, { logo: "present" }, { name: "PIKACHU/GREY FELT HAT" }, { finish: "non-holo" }]) {
        const settled: any = settle(read(change));
        assert.deepEqual([value(settled, "set"), value(settled, "number"), value(settled, "finish"), value(settled, "name"), settled.issues], [SET, "085", "non-holo", wanted.name, []], JSON.stringify(change));
        assert.equal(settled.printingAssessment.observations[0].value, "absent");
    }
    assert.equal(value(settle(read(), LABEL, ""), "finish"), "holo", "a card sold in two finishes keeps the reading");
    assert.deepEqual(settle(read({ issues: ["stock-photo", "special-printing"] })).issues, ["stock-photo"]);
    assert.deepEqual(settle(read({ stamp: "present" })).issues, ["special-printing"], "a stamp on the card");
});

test("a label that names anything else leaves the reading alone", () => {
    for (const text of ["2023 P.M. BLACK STAR PROMO POKEMON X VAN GOGH PIKACHU/GFH-2 CARD PK-EN MINT 9", LABEL.replace("085", "086"), LABEL.replace("SVP EN", "SWSH BLACK STAR PROMO"), LABEL.replace("PIKACHU", "EEVEE"),
        LABEL + " STAFF", LABEL + " REVERSE FOIL", LABEL + " HOLO", ""]) {
        const reading = read();
        assert.equal(settle(reading, text), reading, text);
    }
    for (const change of [{ number: "027" }, { name: "Eevee with Straw Hat" }]) {
        const reading = read(change);
        assert.equal(settle(reading), reading, "the card in the holder is another one");
    }
});
