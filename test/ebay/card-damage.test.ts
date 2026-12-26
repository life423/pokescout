import assert from "node:assert/strict";
import test from "node:test";
import { listedAsDamaged, sellerDisclosesSevereDamage, sellerDisclosesCardCrease, sellerDisclosesCardPeel, sellerDisclosesCardInk } from "../../server/ebay/card-damage.ts";

test("damage labels concern the card itself", () => {
    for (const title of ["Raichu 14/102 Damaged", "Raichu DMG", "Damaged card in a sleeve"]) assert.ok(listedAsDamaged(title));
    for (const title of ["Not damaged", "Damaged sleeve", "Holder is damaged", "No damage", "May be damaged"]) assert.ok(!listedAsDamaged(title));
});
import { sellerDescriptionNotes } from "../../server/ebay/listings.ts";

test("seller crease disclosures from Jolteon, Scyther, Kangaskhan and Articuno", () => {
    for (const text of ["Significant edgewear, multiple creases and surface grime",
        "Flaws including multiple small creases, surface scratches and wear",
        "Scratches on the holo, a small crease near the top",
        "Light chipping as well as a surface crease under the picture"])
        assert.ok(sellerDisclosesCardCrease([text]), text);
    for (const text of ["No surface crease", "Not multiple creases", "The sleeve has multiple small creases",
        "The packaging has a surface crease", "Some cards may have multiple creases", "Possibly a surface crease"])
        assert.equal(sellerDisclosesCardCrease([text]), false, text);
});

test("only an affirmative card crease disclosure triggers the safeguard", () => {
    assert.equal(sellerDisclosesCardCrease(["Seller description: Card Notes: There is a crease that you can feel and see from the back top, but less noticeable from the front"]), true);
    for (const note of ["No creases", "There is no crease on the card", "The card is crease-free", "The sleeve has a crease", "Some cards may have a crease", "If there is a crease, check the photos"]) {
        assert.equal(sellerDisclosesCardCrease([note]), false, note);
    }
});

test("a title disclosing a peel is distinguished from negation and holder damage", () => {
    assert.equal(sellerDisclosesCardPeel(["Pokemon TCG Neo Revelation #07/64 Ho-oh (7) HP (Small Peel)"]), true);
    for (const text of ["No peeling on the card", "The sleeve has a small peel", "Sticker peeling on the holder", "There might be a peel"]) {
        assert.equal(sellerDisclosesCardPeel([text]), false, text);
    }
});

test("the final item response retains the Ninetales-style seller disclosure", () => {
    const notes = sellerDescriptionNotes({ itemId: "v1|198708380375|0", description:
        "<p>Card Notes: There is a crease that you can feel and see from the back top, but less noticeable from the front.</p>" } as any);
    assert.equal(sellerDisclosesCardCrease(notes), true);
});

test("Nidoking seller notes preserve structural damage and card tape without shipping instructions", () => {
    const notes = sellerDescriptionNotes({ description: "<p>Visible bend on back.</p><p>Card was taped.</p><p>Sleeve taped for shipping.</p>" });
    assert.equal(sellerDisclosesCardCrease(notes), true);
    assert.ok(notes.some(note => note.includes("Card was taped")));
    assert.ok(!notes.some(note => note.includes("Sleeve taped")));
});

test("Hitmonchan 920262723138 distinguishes card ink from print and holder notes", () => {
    for (const note of ["MP Ink on back", "Inked edges", "Pen marks on the card"]) {
        assert.ok(sellerDisclosesCardInk([note]));
        assert.ok(sellerDisclosesCardInk(sellerDescriptionNotes({ description: note })));
    }
    for (const note of ["No ink on back", "Ink on back of sleeve", "Factory ink on back", "Ink dot printing error", "Possible ink on back", "Ink attack"])
        assert.ok(!sellerDisclosesCardInk([note]));
});

test("Snorlax return instructions are not card damage evidence", () => {
    const policy = "<p>Damaged or Incorrect Items</p><p>We will request photos of the damaged or incorrect item to expedite the process.</p>";
    assert.deepEqual(sellerDescriptionNotes({ description: policy }), []);
    const notes = sellerDescriptionNotes({ description: policy + "<p>This card has a crease on the back.</p>" });
    assert.equal(sellerDisclosesCardCrease(notes), true);
});

test("Vileplume inspection advice alone does not confirm a crease", () => {
    const advice = "Check the back and edges for whitening, and view the surface at an angle for dents or creases";
    assert.equal(sellerDisclosesCardCrease(["Seller description: " + advice]), false);
    assert.deepEqual(sellerDescriptionNotes({ description: advice }), []);
    for (const description of [advice + ". This card has a crease.", "Visible crease, " + advice, advice + ", crease on back"]) {
        assert.ok(sellerDisclosesCardCrease(sellerDescriptionNotes({ description })));
    }
});

test("Aerodactyl structural integrity heading is not a positive crease disclosure", () => {
    const heading = "• Creasing &amp; Structural Integrity: ";
    const flat = "Card lies flat with structural integrity";
    assert.equal(sellerDisclosesCardCrease(sellerDescriptionNotes({ description: heading + flat })), false);
    assert.equal(sellerDisclosesCardCrease(["Seller description: • Creasing Structural Integrity: " + flat]), false);
    for (const disclosure of ["Small crease at the bottom", flat + ", but there is a bend on the back"]) {
        assert.ok(sellerDisclosesCardCrease(sellerDescriptionNotes({ description: heading + disclosure })));
    }
});

test("Dragonite attack damage is not seller condition evidence", () => {
    const attack = "<p>Slam \u2014 40\u00d7 damage</p><p>This attack does 40 damage times the number of heads.</p>";
    assert.deepEqual(sellerDescriptionNotes({ description: attack }), []);
    assert.ok(sellerDisclosesCardCrease(sellerDescriptionNotes({ description: attack + "A crease crosses Slam." })));
});

test("Dark Alakazam attack instructions do not obscure seller damage", () => {
    const attack = "<p>Teleport Blast \u2014 30 damage</p><p>(Do the damage before switching the Pok\u00e9mon.)</p>";
    const notes = sellerDescriptionNotes({ description: attack + "<p>Very small crease in bottom left corner.</p>" });
    assert.deepEqual(notes, ["Seller description: Very small crease in bottom left corner"]);
    assert.equal(sellerDisclosesCardCrease(notes), true);
});

test("Kabutops seller grade definitions are separate from actual copy damage", () => {
    const guide = "<p>MP - Moderate Play cards will have severe whitening, minor creases, surface issues.</p>" +
        "<p>HP - Heavily Played cards will have very worn edges/corners, severe and prominent creases.</p>";
    assert.deepEqual(sellerDescriptionNotes({ description: guide }), []);
    assert.equal(sellerDisclosesCardCrease(sellerDescriptionNotes({ description: guide + "<p>This card has a crease.</p>" })), true);
    // Dark Alakazam 407245627378, December 24: a clean copy was dropped over its seller's list of what a grade allows.
    assert.deepEqual(sellerDescriptionNotes({ description: "<li>Major edge chipping, tears, or paper loss</li>" }), []);
    for (const own of ["Edge chipping and paper loss on the back", "This card has edge chipping, a small tear, or paper loss"])
        assert.equal(sellerDisclosesSevereDamage(sellerDescriptionNotes({ description: own })), true, own);
});

test("what a grade allows is no fault of the copy sold at that grade", () => {
    // Wigglytuff 16/64, December 26: two near mint copies at $44.98 lost their place to "Surface: Minor indentations" in this list.
    const guide = "<p>This card is in Near Mint (NM) condition, meaning it may have minor defects. According to eBay's guidelines for NM condition, the following imperfections are acceptable:</p>"
        + "<ul><li>Edges: Minor whitening on edges.</li><li>Scratches/Scuffing: Minor surface scratches/scuffs.</li><li>Surface: Minor indentations.</li><li>Corners: Minor chipping on corners.</li><li>Creases: NONE.</li></ul>";
    const damaged = (description: string) => { const notes = sellerDescriptionNotes({ description }); return sellerDisclosesCardCrease(notes) || sellerDisclosesSevereDamage(notes); };
    assert.deepEqual(sellerDescriptionNotes({ description: guide }), []);
    for (const own of ["This card has a crease.", "There is a dent on the back."]) {
        assert.equal(damaged(`<p>${own}</p>${guide}`), true, `${own}, before`);
        assert.equal(damaged(`${guide}<p>${own}</p>`), true, `${own}, after`);
    }
    assert.equal(damaged("<p>This card has the following flaws:</p><ul><li>Surface: Minor indentations.</li></ul>"), true);
    assert.equal(damaged("<p>These flaws are not acceptable to some buyers:</p><ul><li>Surface: Minor indentations.</li></ul>"), true);
});

test("a seller's explanation of each condition says nothing about the copy for sale", () => {
    // Dark Alakazam 407245627378 and Espeon 366860344158, December 24 and 25: clean copies, left out over the Damaged entry.
    const bullets = "<p>Condition guide</p><b>Near Mint (NM)</b><ul><li>Minor edge wear</li></ul><b>Lightly Played (LP)</b><ul><li>Minor scratches</li></ul><b>Heavily Played (HP)</b><ul><li>Heavy whitening</li></ul>" +
        "<b>Damaged (DMG)</b><ul><li>Major edge chipping, tears, or paper loss</li><li>Major surface indentations</li><li>Creases</li></ul>";
    const lines = "NM = Near Mint: minimal wear<br>LP = Lightly Played: light scratches<br>MP = Moderately Played: visible wear<br>DMG = Damaged: major creases, tears, water damage, peeling";
    const damaged = (description: string) => { const notes = sellerDescriptionNotes({ description }); return sellerDisclosesCardCrease(notes) || sellerDisclosesSevereDamage(notes); };
    for (const guide of [bullets, lines]) {
        assert.deepEqual(sellerDescriptionNotes({ description: guide }), []);
        for (const own of ["This card has a crease", "Crease on the front middle left of the card", "There is a crease near the top"]) {
            assert.equal(damaged(`<p>${own}</p>${guide}`), true, `${own}, before`);
            assert.equal(damaged(`${guide}<p>${own}</p>`), true, `${own}, after`);
        }
        assert.equal(damaged(`<p>Creased, sold as is</p>${guide}`), true, "whatever comes before the list is about this copy");
    }
    assert.equal(damaged("<p>LP</p><p>DMG = Damaged: major creases, tears</p>"), true, "one or two conditions make no list");
});

test("flaws joined by or on a line of their own are the rest of a list, not a flaw of this card", () => {
    for (const text of ["<p>No major</p><p>creases or bends</p>", "Creases or bends.", "Scratches, or major dents"]) assert.deepEqual(sellerDescriptionNotes({ description: text }), [], text);
    for (const text of ["Creases and bends", "Crease on the back", "Card has creases or bends on the corner"]) assert.equal(sellerDescriptionNotes({ description: text }).length, 1, text);
});

test("what a seller rules out after a crease doesn't take the crease back", () => {
    // Italian listing 397831958476, December 25.
    for (const text of ["Little crease on right corner, no bends, no water damage", "Small crease on the back and no scratches"])
        assert.equal(sellerDisclosesCardCrease([text]), true, text);
    for (const text of ["No scratches, creases, no bends", "No creases, no bends, no water damage", "No scratches, no creases and no dents", "Without scratches, creases or dents, no stains"])
        assert.equal(sellerDisclosesCardCrease([text]), false, text);
});

test("a title that names one flaw and rules out another, with no comma between, still names the flaw", () => {
    // Feraligatr 5/111, item 860158143244, December 25: shown as Mint, PSA 9.
    for (const text of ["Feraligatr 5/111 Rare Neo Genesis Holo LP+ Back indentation No Crease Swirl", "small dent no creases", "Corner crease without scratches"])
        assert.equal(sellerDisclosesCardCrease([text]), true, text);
    for (const text of ["NM No indentation No Crease Swirl", "No dents no creases no scratches", "Never bent no creases", "Dented case no scratches"])
        assert.equal(sellerDisclosesCardCrease([text]), false, text);
});

test("a crease described in Italian, German, French or Spanish counts like one in English", () => {
    for (const text of ["Leggera piega", "starker Knick in der Karte", "La carta presenta una piega in alto a destra", "alcune piccole grinze nella parte frontale",
        "Leggera piega, nessun graffio", "Die Karte hat einen Knick oben links", "Karte ist leicht geknickt, keine Kratzer", "Hat noch einen Knick", "La carte a une pliure au dos",
        "Petit pli dans le coin", "La carta tiene un doblez en la esquina", "Nessun graffio ma una piega sul retro"])
        assert.equal(sellerDisclosesCardCrease(["Seller description: " + text]), true, text);
    for (const text of ["Nessuna piega", "Senza graffi, pieghe o ammaccature", "La carta non presenta pieghe", "La bustina ha una piega", "Le carte possono avere pieghe",
        "Keine Knicke", "Karte ohne Kratzer, Knicke oder Falten", "Bitte nicht knicken", "Die H\u00fclle hat einen Knick", "Lo stato delle carte",
        "Aucun pli", "Carte sans pliure ni rayure", "Envoi sous pli suivi", "Exp\u00e9di\u00e9 dans un pli cartonn\u00e9", "Sin dobleces", "Knick knacks and toys"])
        assert.equal(sellerDisclosesCardCrease(["Seller description: " + text]), false, text);
});

test("a description keeps its foreign crease, and accents written as codes don't cut words in two", () => {
    assert.deepEqual(sellerDescriptionNotes({ description: "<p>Spedizione veloce.</p><p>La carta presenta una piega in alto a destra</p>" }), ["Seller description: La carta presenta una piega in alto a destra"]);
    assert.deepEqual(sellerDescriptionNotes({ description: "<p>Die H&uuml;lle hat einen Knick</p>" }), []);
});
