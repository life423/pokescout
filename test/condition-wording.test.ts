import assert from "node:assert/strict";
import test from "node:test";
import { agreeingNotes, agreesWithSeller, listedAsDamaged, sellerCeiling, sellerConditionClass, sellerWarningText, withinSellerCeiling, withoutConditionSpecifics, withoutConditionWording } from "../shared/condition-wording.ts";

test("a title that says LP on a listing marked moderately played leaves one note, the lower one", () => {
    // Venusaur 30/165, December 26: the page said both "lightly played" and "moderately played at best".
    const title = "Venusaur 30/165 Holo MP/LP", photos = { condition: "near-mint" as const, grade: 8, cgcGrade: 8, summary: "Light whitening." };
    const search = withinSellerCeiling(photos, title), live = withinSellerCeiling(search, title, "Moderately played (Very good)");
    assert.deepEqual([search.condition, live.condition], ["lightly-played", "moderately-played"], "MP/LP leaves room for LP");
    assert.equal(live.summary, "Light whitening. The seller calls it moderately played at best, so it isn’t shown as better than that.");
});

test("condition words leave the title, card identity stays", () => {
    assert.equal(withoutConditionWording("Charizard ex 199/165 151 NM/M Pack Fresh"), "Charizard ex 199/165 151");
    assert.equal(withoutConditionWording("Alakazam 1/102 Base Set Holo 80 HP LP"), "Alakazam 1/102 Base Set Holo 80 HP");
    assert.equal(withoutConditionWording("Lugia 9/111 Neo Genesis PSA 10 GEM MINT"), "Lugia 9/111 Neo Genesis PSA 10");
    assert.equal(withoutConditionWording("Umbreon VMAX 215/203 Near Mint+ Great Condition"), "Umbreon VMAX 215/203");
    assert.equal(withoutConditionWording("Blastoise 2/102 Heavily Played (HP), Damaged"), "Blastoise 2/102 (),");
    assert.equal(withoutConditionWording("Blastoise 2/102 100 HP Base Set 1999 HP"), "Blastoise 2/102 100 HP Base Set 1999");
});

test("condition item specifics are dropped, others stay", () => {
    assert.deepEqual(withoutConditionSpecifics({ "Card Condition": "Near mint or better", Set: "Base Set", "Condition Description": "Clean" }), { Set: "Base Set" });
});

test("seller labels map to display classes only", () => {
    assert.equal(sellerConditionClass("Near mint or better"), "near-mint");
    for (const label of ["Near-Mint", "near - mint", "NearMint", "NM"]) assert.equal(sellerConditionClass(label), "near-mint", label);
    assert.equal(sellerConditionClass("Mint"), "mint");
    assert.equal(sellerConditionClass("Lightly played (Excellent)"), "lightly-played");
    assert.equal(sellerConditionClass("Heavily played (Poor)"), "heavily-played");
    assert.equal(sellerConditionClass(null), null);
});

test("Near mint or better leaves room for photos that show Mint", () => {
    for (const [label, condition, agrees] of [["Near mint or better", "mint", true], ["Near-Mint or Better", "mint", true], ["Near mint or better", "near-mint", true],
        ["Near mint or better", "lightly-played", false], ["Near mint", "mint", false], ["Lightly played (Excellent)", "mint", false], ["Ungraded", "mint", true], [null, "damaged", true]] as const)
        assert.equal(agreesWithSeller(label, condition), agrees, `${label} | ${condition}`);
});

test("a seller who calls the copy played or damaged sets a ceiling, and a mixed title counts as its better word", () => {
    for (const [title, label, ceiling] of [["Pichu 12/111 HP", null, "heavily-played"], ["Pichu 12/111", "Heavily played (Poor)", "heavily-played"], ["Pichu 12/111 LP", "Heavily played (Poor)", "heavily-played"],
        ["Pichu 12/111 Damaged", "Ungraded", "damaged"], ["Pichu 12/111 DMG", null, "damaged"], ["Pichu 12/111 HP/DMG", null, "heavily-played"],
        ["Pichu 12/111 MP/HP", null, "moderately-played"], ["Pichu 12/111 MP-HP", "Heavily played (Poor)", "heavily-played"], ["Pichu HP/MP", "Ungraded", "moderately-played"],
        ["Pichu Moderately Played/Damaged", null, "moderately-played"], ["Pichu LP/MP/HP", null, "lightly-played"], ["Pichu 12/111 HP, not MP", null, "heavily-played"], ["Pichu 30 HP MP", null, "moderately-played"], ["Pichu LP/DMG", null, "lightly-played"], ["Pichu 30 HP", null, null], ["Pichu 12/111 Neo Genesis 2000 HP", null, "heavily-played"], ["1999 HP Pikachu 40 HP", null, "heavily-played"], ["Pichu 120HP", null, null], ["Pichu 12/111 Heavy Played", null, "heavily-played"], ["Pichu 12/111 not damaged", null, null], ["Pichu, damaged case", null, null],
        ["Pichu 12/111 MP", "Moderately played (Very good)", "moderately-played"], ["Pinsir 9/64 LP-/MP+", "Moderately played (Very good)", "moderately-played"], ["Pichu 12/111 Holo", "Near mint or better", null], ["Pichu 12/111 HP, not NM", null, "heavily-played"]] as const)
        assert.equal(sellerCeiling(title, label), ceiling, `${title} | ${label}`);
});

test("a seller's \"lightly played\" holds a copy to that, in the title or eBay's condition field, and a word that leaves room sets nothing", () => {
    // Koga's Beedrill 9/132, December 26: a $22 copy titled "LP" with two photos was shown as near mint and led over a clean $35 one.
    const nearMint = "Near mint or better", lp = "Lightly played (Excellent)";
    for (const [title, label] of [["Koga's Beedrill 9/132 Holo Gym Challenge Unlimited 2000 Pokemon LP", nearMint], ["Pichu 12/111 LP+", null], ["Pichu lightly-played", null], ["Pichu light play", null], ["Pichu 12/111", lp],
        ["Pichu 12/111 NM", lp], ["Pichu 12/111 LP", lp], ["Pichu LP-NM", lp], ["Pichu 60 HP LP", null]] as const) assert.equal(sellerCeiling(title, label), "lightly-played", `${title} | ${label}`);
    for (const [title, label] of [["Pichu LP or better", null], ["Pichu LP+ or Better", null], ["Pichu not LP", null], ["Pichu Excellent", null], ["Pichu may have wear, see photos", nearMint],
        ["Pichu no creases, sold as is", null], ["Pichu never played", null], ["Pichu World Championship card played by the winner", null]] as const) assert.equal(sellerCeiling(title, label), null, `${title} | ${label}`);
});

test("a seller's \"near mint\" holds a copy to that, and words that leave room for mint set nothing", () => {
    const nearMint = "Near mint or better", lp = "Lightly played (Excellent)";
    for (const [title, label] of [["Pichu NM", nearMint], ["Near Mint Pichu 12/111", null], ["Pichu NM/LP", null], ["Pichu LP-NM", null], ["Pichu, pick NM LP MP HP", null], ["Pichu NM+", null], ["Pichu 12/111", "Near mint"]] as const) assert.equal(sellerCeiling(title, label), "near-mint", `${title} | ${label}`);
    for (const [title, label] of [["Pichu Mint", null], ["Pichu NM/M", null], ["Pichu NM-MT", null], ["Pichu NM or better", null], ["Pichu 12/111", nearMint], ["Pichu pack fresh NM", null], ["Pichu 12/111", null], ["Pichu not NM", null]] as const) assert.equal(sellerCeiling(title, label), null, `${title} | ${label}`);
    const mint = { condition: "mint" as const, grade: 9, cgcGrade: 9.5, summary: "Clean corners." }, capped = withinSellerCeiling(mint, "Pichu NM");
    assert.deepEqual([capped.condition, capped.grade, capped.cgcGrade], ["near-mint", 8, 8.5]);
    assert.equal(withinSellerCeiling(mint, "Pichu Mint"), mint);
    const played = { ...mint, condition: "lightly-played" as const, grade: 6, cgcGrade: 6.5 };
    assert.equal(withinSellerCeiling(played, "Pichu NM"), played, "never raised");
});

test("the seller's ceiling lowers a grade, never raises one, and applies once", () => {
    const grade = (condition: "near-mint" | "heavily-played" | "damaged" | null, psa: number | null) => ({ condition, grade: psa, cgcGrade: psa && psa + 0.5, summary: "Clean corners." });
    const lowered = withinSellerCeiling(grade("near-mint", 7), "Pichu HP");
    assert.deepEqual(lowered, { condition: "heavily-played", grade: 4, cgcGrade: 4.5, summary: "Clean corners. The seller calls it heavily played, so it isn’t shown as better than that." });
    assert.equal(withinSellerCeiling(lowered, "Pichu HP"), lowered);
    assert.deepEqual([withinSellerCeiling(grade("near-mint", 7), "Pichu Damaged")].map(row => [row.condition, row.grade, row.cgcGrade]), [["damaged", 3, 3]]);
    assert.deepEqual([withinSellerCeiling(grade("near-mint", 9), "Pichu LP")].map(row => [row.condition, row.grade, row.cgcGrade]), [["lightly-played", 6, 6.5]]);
    const mixed = withinSellerCeiling(grade("near-mint", 8), "Dark Charizard 4/82 MP/HP");
    assert.deepEqual(mixed, { condition: "moderately-played", grade: 5, cgcGrade: 5.5, summary: "Clean corners. The seller calls it moderately played at best, so it isn’t shown as better than that." });
    assert.equal(withinSellerCeiling(mixed, "Dark Charizard 4/82 MP/HP"), mixed);
    for (const [assessment, title] of [[grade("heavily-played", 4), "Pichu MP/HP"], [grade("damaged", 2), "Pichu MP/HP"], [grade("moderately-played", 5), "Pichu MP/HP"], [grade("damaged", 2), "Pichu HP"], [grade("heavily-played", 3), "Pichu NM"], [grade("lightly-played", 6), "Pichu LP"], [grade("moderately-played", 5), "Pichu LP"], [grade("near-mint", 7), "Pichu NM/LP"], [grade(null, null), "Pichu HP"]] as const)
        assert.equal(withinSellerCeiling(assessment, title), assessment, title);
});

test("a copy is shown as the lower of its seller's word and what its photos show", () => {
    const photos = { "near-mint": [8, 8.5], "lightly-played": [6, 6.5], "moderately-played": [4, 4.5] } as const;
    for (const [seller, seen, shown] of [["LP", "near-mint", "lightly-played"], ["LP", "moderately-played", "moderately-played"], ["MP", "near-mint", "moderately-played"], ["MP", "lightly-played", "moderately-played"],
        ["NM", "lightly-played", "lightly-played"], ["NM", "moderately-played", "moderately-played"], ["NM", "near-mint", "near-mint"]] as const) for (const inTitle of [true, false]) {
        const [grade, cgcGrade] = photos[seen], label = { NM: "Near mint or better", LP: "Lightly played (Excellent)", MP: "Moderately played (Very good)" }[seller];
        assert.equal(withinSellerCeiling({ condition: seen, grade, cgcGrade, summary: "" }, inTitle ? `Pichu 12/111 ${seller}` : "Pichu 12/111", inTitle ? null : label).condition, shown, `${seller}, photos ${seen}`);
    }
});

type Condition = Parameters<typeof agreeingNotes>[0]["condition"];
test("the notes behind a grade never sum the card up as another condition", () => {
    const cases: [Condition, string, string][] = [
        ["near-mint", "Light edge wear supports “Lightly Played”.", "Light edge wear supports “Near Mint”."],
        ["near-mint", "Overall lightly played.", "Overall near mint."],
        ["near-mint", "The wear supports a Lightly Played grade; no crease is visible.", "The wear supports a Near Mint grade; no crease is visible."],
        ["heavily-played", "Overall condition is moderately played; edges are whitened.", "Overall condition is heavily played; edges are whitened."],
        ["mint", "The photos support a near-mint card.", "The photos support a mint card."],
    ];
    for (const [condition, said, shown] of cases) {
        const agreed = agreeingNotes({ condition, grade: 5, summary: said, findings: [{ detail: said }] });
        assert.equal(agreed.summary, shown);
        assert.equal(agreed.findings[0]!.detail, shown);
        assert.equal(agreeingNotes(agreed), agreed, "a second pass changes nothing");
    }
    const kept: [Condition, string][] = [
        ["near-mint", "A nick near the damaged corner is visible."],
        ["near-mint", "Text reads 80 HP. No damaged areas are visible."],
        ["near-mint", "Wear is consistent with lightly played to near mint."],
        ["lightly-played", "Corner whitening keeps this copy below near mint."],
        ["lightly-played", "Slight wear is not moderately played."],
        ["damaged", "The seller calls it heavily played, so it isn’t shown as better than that."],
    ];
    for (const [condition, summary] of kept) assert.equal(agreeingNotes({ condition, grade: 5, summary, findings: [] }).summary, summary);
});

test("asking beside a DM means a message, and other words in the title don't", () => {
    for (const title of ["Pinsir 9/64 DM for scans", "Pinsir 9/64 DM for more", "Pinsir 9/64 DM with offers", "Pinsir 9/64 DM any questions"]) assert.equal(listedAsDamaged(title), false, title);
    for (const title of ["Pinsir 9/64 DM Free Shipping", "Pinsir 9/64 DM See Photos", "Pinsir 9/64 DM - See Photos"]) assert.equal(listedAsDamaged(title), true, title);
});

test("DM in a title means damaged, unless it asks for a message", () => {
    // Kangaskhan 21/64 and Hitmonchan 7/102, December 26: both copies said DM, and one was graded like any other.
    for (const title of ["Kangaskhan (21) Unlimited [JU - 21/64] DM", "Raichu 14/102 DM Base Set Pokemon", "Moltres (12)-12/62-Fossil-DM-Holo Rare", "Pinsir (9) [Unlimited Holofoil DM - Jungle 09/64]", "Kabutops (24) Unlimited [FO - 24/62]DM", "Kangaskhan (21, DM-Flake/Edge) - Jungle"]) {
        assert.equal(listedAsDamaged(title), true, title);
        assert.equal(sellerCeiling(title), "damaged", title);
        assert.equal(sellerWarningText(title), "Seller’s title says “DM” (damaged).");
        assert.doesNotMatch(withoutConditionWording(title), /\bDM\b/);
    }
    assert.equal(sellerCeiling("Jumpluff 7/111 HP/DM"), "heavily-played");
    for (const title of ["Pichu 12/111 NM DM me with offers", "Pichu 12/111 DM for photos", "Pichu 12/111 dm", "PICHU 12/111 DM ME WITH OFFERS", "Pichu 12/111 please DM", "Pichu 12/111 DM’s open",
        "Pichu 12/111 SEND DM", "Pichu 12/111 DM OPEN", "Pichu 12/111 DM: OFFERS WELCOME", "Pichu 12/111 DM-ME FOR PHOTOS", "Pichu Neo Genesis DM Holo",
        "Reshiram GX 11/70 Dragon Majesty | DM", "Reshiram GX DM 11/70"]) assert.equal(listedAsDamaged(title), false, title);
});

test("a title that calls the copy poor or fair holds it to heavily played, unless the word is about something else", () => {
    for (const title of ["Scyther 10/64 Jungle Holo Fair-", "Scyther 10/64 (Fair)", "Scyther 10/64 fair condition", "Scyther 10/64 Fair/Poor", "Electrode 18/64 Jungle Rare Poor"])
        assert.equal(sellerCeiling(title), "heavily-played", title);
    for (const title of ["Scyther 10/64 fair price", "Scyther 10/64 a fair deal", "Pikachu World's Fair", "Scyther 10/64 poor centering", "Scyther 10/64 poor photos", "Scyther 10/64 not poor", "Scyther 10/64 Good/Fair"])
        assert.equal(sellerCeiling(title), null, title);
    assert.equal(sellerCeiling("Scyther 10/64 NM poor centering"), "near-mint");
});
