import assert from "node:assert/strict";
import test from "node:test";
import { baseSetPrintingGate, printingGateForSet, validatePrintingAssessment, PRINTING_SCHEMA } from "../../server/search/listing-printing.ts";
import { normalizedPhoto, photoEvidenceKey } from "../../shared/listing-evidence.ts";
import { originalPrinting } from "./printing-fixture.ts";

test("original release is separate from edition and clear region evidence is required", () => {
    for (const edition of ["unlimited", "any"]) assert.equal(baseSetPrintingGate(originalPrinting(), edition).supported, true);
    const unreadable = { ...originalPrinting(), observations: originalPrinting().observations.map(item =>
        item.feature === "anniversary-mark" ? { ...item, value: "unreadable" as const, evidence: "The logo region is behind glare." } : item) };
    assert.deepEqual(baseSetPrintingGate(unreadable, "any").supported, false);
    assert.equal(baseSetPrintingGate(unreadable, "any").conflict, false);
    const noEdition = { ...originalPrinting(), edition: null, observations: originalPrinting().observations.filter(item => !["edition-stamp", "artwork-shadow"].includes(item.feature)) };
    assert.equal(baseSetPrintingGate(noEdition, "any").supported, false, "Any edition still needs a known printing for value comparison");
    assert.equal(baseSetPrintingGate(noEdition, "unlimited").supported, false);
    const copyright = { ...originalPrinting(), observations: originalPrinting().observations.map(item =>
        item.feature === "copyright-line" ? { ...item, evidence: "1999–2000 Wizards" } : item) };
    assert.equal(baseSetPrintingGate(copyright, "any").supported, true, "the genuine fourth-print copyright range is not confused with a modern release");
    const explicitFeatures = { ...originalPrinting(), edition: null };
    assert.equal(baseSetPrintingGate(explicitFeatures, "unlimited").supported, true);
    assert.equal(validatePrintingAssessment(explicitFeatures, 1)?.edition, "unlimited", "clear features safely name an omitted edition label");
    assert.equal(baseSetPrintingGate({ ...originalPrinting(), edition: "shadowless" }, "any").supported, false, "a contradictory AI label needs review");
});

test("known visual releases reject the reverse wrong-printing request and do not infer unreadable reprint marks", () => {
    for (const set of ["Celebrations", "Celebrations Classic Collection", "Base Set 2", "Evolutions", "Evolving Skies"])
        assert.equal(printingGateForSet(originalPrinting(), set, "any")?.conflict, true, set);
    assert.equal(printingGateForSet(originalPrinting(), "", "any"), null, "a broad name-only search has no requested release to contradict");
    const reprint = { ...originalPrinting(), release: "celebrations" as const, edition: null,
        observations: originalPrinting().observations.map(item => item.feature === "anniversary-mark" ? { ...item, value: "present" as const, evidence: "Yellow Pikachu 25 logo is clearly visible." } : item) };
    assert.equal(printingGateForSet(reprint, "Celebrations", "any")?.supported, true);
    assert.equal(printingGateForSet(reprint, "Base Set 2", "any")?.conflict, true);
    const unreadable = { ...reprint, observations: reprint.observations.map(item => item.feature === "anniversary-mark" ? { ...item, value: "unreadable" as const } : item) };
    assert.equal(printingGateForSet(unreadable, "Celebrations", "any")?.supported, false);
    assert.equal(printingGateForSet(unreadable, "Celebrations", "any")?.conflict, false);
});

test("reprint marks override seller identity and a contradictory original release label", () => {
    for (const feature of ["anniversary-mark", "expansion-symbol"] as const) {
        const marked = { ...originalPrinting(), observations: originalPrinting().observations.map(item =>
            item.feature === feature ? { ...item, value: "present" as const, evidence: feature === "anniversary-mark"
                ? "A clear incompatible release mark is visible." : "The Base Set 2 symbol is visible right of the art." } : item) };
        for (const edition of ["any", "unlimited"]) {
            const result = baseSetPrintingGate(marked, edition);
            assert.equal(result.conflict, true); assert.equal(result.supported, false);
        }
    }
    for (const release of ["celebrations", "base-set-2", "evolutions"] as const)
        assert.equal(baseSetPrintingGate({ ...originalPrinting(), release }, "any").conflict, true);
    // Original Base Set prints no expansion symbol. A "present" reading that names no later set,
    // or describes the rarity star or the type symbol, is a misread card mark, not proof of a reprint.
    for (const evidence of ["An expansion symbol is visible at lower right.", "Grass-leaf symbol beside 100 HP.", "Base Set star symbol beside 15/102."]) {
        const misread = { ...originalPrinting(), observations: originalPrinting().observations.map(item =>
            item.feature === "expansion-symbol" ? { ...item, value: "present" as const, evidence } : item) };
        assert.equal(baseSetPrintingGate(misread, "unlimited").conflict, false, evidence);
        assert.equal(baseSetPrintingGate(misread, "unlimited", "label").supported, true, evidence);
    }
});

test("a Base Set 2 reading contradicted by an x/102 number or original copyright years is not a reprint rejection", () => {
    // Two real Venusaur 15/102 readings whose eBay item specifics said Base Set 2.
    const star = { release: "base-set-2" as const, edition: null, confidence: "high" as const, observations: [
        { feature: "anniversary-mark" as const, value: "absent" as const, photoIndices: [1], evidence: "No Pikachu anniversary logo on visible card front." },
        { feature: "expansion-symbol" as const, value: "present" as const, photoIndices: [1], evidence: "Black star expansion symbol beside 15/102." },
        { feature: "copyright-line" as const, value: "present" as const, photoIndices: [1], evidence: "©1995, 96, 98 Nintendo, Creatures, GAMEFREAK ©1999 Wizards." },
        { feature: "front-layout" as const, value: "present" as const, photoIndices: [1], evidence: "Base Set 2 Venusaur front layout with 15/102 number and star." }] };
    const named = { ...star, observations: star.observations.map(item => item.feature === "expansion-symbol"
        ? { ...item, evidence: "Base Set 2 symbol visible beside 15/102." } : item) };
    for (const reading of [star, named]) assert.equal(baseSetPrintingGate(reading, "any").conflict, false);
    // A genuine Base Set 2 copy still conflicts.
    const genuine = { ...star, observations: [
        { feature: "expansion-symbol" as const, value: "present" as const, photoIndices: [1], evidence: "Base Set 2 symbol beside 18/130." },
        { feature: "copyright-line" as const, value: "present" as const, photoIndices: [1], evidence: "©1995, 96, 98, 99 Nintendo ©1999-2000 Wizards." }] };
    assert.equal(baseSetPrintingGate(genuine, "any").conflict, true);
});

test("a clear absent anniversary region distinguishes other-set originals from Celebrations reprints", () => {
    const original = { ...originalPrinting(), release: "other" as const, edition: null };
    assert.equal(printingGateForSet(original, "Celebrations: Classic Collection", "any")?.conflict, true);
    assert.equal(printingGateForSet(original, "Neo Revelation", "any"), null);
    for (const feature of ["front-layout", "anniversary-mark"] as const) {
        const obscured = { ...original, observations: original.observations.map(item => item.feature === feature ? { ...item, value: "unreadable" as const } : item) };
        assert.equal(printingGateForSet(obscured, "Celebrations", "any")?.conflict, false);
    }
    assert.equal(printingGateForSet({ ...original, confidence: "low" }, "Celebrations", "any")?.conflict, false);
});

test("clear follow-up regions answer obscured views but contradictory visible features do not pass", () => {
    const reading = originalPrinting();
    reading.observations.push({ feature: "anniversary-mark", value: "unreadable", photoIndices: [2], evidence: "Glare hides this region in the tilted view." });
    assert.equal(baseSetPrintingGate(reading, "unlimited").supported, true);
    reading.observations.push({ feature: "anniversary-mark", value: "present", photoIndices: [3], evidence: "The 25th anniversary logo is visible." });
    assert.equal(baseSetPrintingGate(reading, "any").supported, false);
    assert.equal(baseSetPrintingGate(reading, "any").conflict, true, "a visible incompatible mark cannot be hidden by a second absence claim");
});

test("edition checks allow a visible first-edition stamp without assuming every card is shadowless", () => {
    const first = { ...originalPrinting(), edition: "first-edition" as const, observations: originalPrinting().observations.map(item =>
        item.feature === "edition-stamp" ? { ...item, value: "present" as const, evidence: "First-edition stamp is legible." } : item) };
    assert.equal(baseSetPrintingGate(first, "first-edition").supported, true);
    assert.equal(baseSetPrintingGate(first, "unlimited").conflict, true);
    assert.equal(validatePrintingAssessment(first, 1)?.edition, "first-edition");
    assert.equal(validatePrintingAssessment({ ...first, observations: [{ ...first.observations[0], photoIndices: [2] }] }, 1), null);
});

test("Shadowless and Unlimited require both clearly observed stamp and printed-frame shadow regions", () => {
    const shadowless = { ...originalPrinting(), edition: "shadowless" as const, observations: originalPrinting().observations.map(item =>
        item.feature === "artwork-shadow" ? { ...item, value: "absent" as const, evidence: "The right and lower illustration frame edges have no printed drop shadow." } : item) };
    assert.equal(baseSetPrintingGate(shadowless, "shadowless").supported, true);
    // The shadow alone holds a copy back; only the stamp or the copyright years rule it out.
    assert.deepEqual([baseSetPrintingGate(shadowless, "unlimited").supported, baseSetPrintingGate(shadowless, "unlimited").conflict], [false, false]);
    assert.deepEqual([baseSetPrintingGate(originalPrinting(), "shadowless").supported, baseSetPrintingGate(originalPrinting(), "shadowless").conflict], [false, false]);
    for (const feature of ["edition-stamp", "artwork-shadow"] as const) {
        const obscured = { ...shadowless, observations: shadowless.observations.map(item => item.feature === feature
            ? { ...item, value: "unreadable" as const, evidence: "Glare obstructs the required printed region." } : item) };
        assert.equal(baseSetPrintingGate(obscured, "shadowless").supported, false);
        assert.equal(baseSetPrintingGate(obscured, "unlimited").supported, false);
        assert.equal(baseSetPrintingGate(obscured, "any").conflict, false, "an unreadable region is not a positive wrong-edition observation");
    }
});

test("v5 requires every visual feature explicitly and normalizes complete readings without filling legacy omissions", () => {
    const legacy = originalPrinting();
    const features = Object.fromEntries(legacy.observations.map(({ feature, ...observation }) => [feature, observation]));
    const input = { release: legacy.release, edition: legacy.edition, confidence: legacy.confidence, features };
    assert.deepEqual(PRINTING_SCHEMA.properties.features.required, legacy.observations.map(item => item.feature));
    assert.deepEqual(validatePrintingAssessment(input, 1), legacy);
    for (const feature of ["anniversary-mark", "expansion-symbol", "artwork-shadow"]) {
        const missing = structuredClone(input); delete missing.features[feature];
        assert.equal(validatePrintingAssessment(missing, 1), null, `a missing ${feature} cannot become a complete v5 read`);
    }
    const oldPartial = { ...legacy, observations: legacy.observations.filter(item => ["copyright-line", "front-layout", "edition-stamp"].includes(item.feature)) };
    const parsed = validatePrintingAssessment(oldPartial, 1)!;
    assert.equal(parsed.observations.length, 3, "accepted legacy evidence is preserved, not padded with imagined features");
    assert.equal(baseSetPrintingGate(parsed, "unlimited").supported, false);
});

test("eBay rendition duplicates share only the same case-sensitive image identifier", () => {
    const supplied = ["https://i.ebayimg.com/images/g/AbC123/s-l225.jpg", "https://i.ebayimg.com/images/g/AbC123/s-l1600.webp?set_id=880000500F",
        "https://thumbs.ebayimg.com/z/AbC123/$_57.JPG?set_id=2"];
    assert.equal(new Set(supplied.map(normalizedPhoto)).size, 1);
    assert.equal(photoEvidenceKey(supplied), photoEvidenceKey([supplied[0]!]));
    assert.notEqual(normalizedPhoto(supplied[0]!), normalizedPhoto(supplied[0]!.replace("AbC123", "abc123")));
    assert.notEqual(normalizedPhoto("https://i.ebayimg.com/unknown.jpg?card=1"), normalizedPhoto("https://i.ebayimg.com/unknown.jpg?card=2"));
    assert.notEqual(normalizedPhoto("https://example.com/images/g/AbC123/s-l225.jpg"), normalizedPhoto(supplied[0]!));
});

test("the 25th anniversary logo rules out every non-Celebrations card, not only Base Set", () => {
    const logo = { ...originalPrinting(), release: "unknown" as const, confidence: "low" as const,
        observations: originalPrinting().observations.map(item => item.feature === "anniversary-mark" ? { ...item, value: "present" as const, evidence: "Pikachu 25 logo at the lower right of the artwork." } : item) };
    for (const set of ["Neo Revelation", "Gym Challenge", "Team Rocket", "Base Set"])
        assert.equal(printingGateForSet(logo, set, "any")?.conflict, true, `a Shining Magikarp-style reprint must not pass as ${set}`);
    assert.equal(printingGateForSet(logo, "Celebrations: Classic Collection", "any")?.conflict, false, "the logo is expected on the reprint itself");
    const unreadable = { ...logo, observations: logo.observations.map(item => item.feature === "anniversary-mark" ? { ...item, value: "unreadable" as const } : item) };
    assert.notEqual(printingGateForSet(unreadable, "Neo Revelation", "any")?.conflict, true, "an unreadable region is uncertainty, not a conflict");
});

test("any Pikachu anniversary logo, 25th or 30th, rules out an original-set search", () => {
    const thirtieth = { ...originalPrinting(), release: "other" as const, edition: null,
        observations: originalPrinting().observations.map(item => item.feature === "anniversary-mark" ? { ...item, value: "present" as const, evidence: "Pikachu head logo with a red 30 at the lower left of the artwork; gold border." } : item) };
    const result = printingGateForSet(thirtieth, "Aquapolis", "any");
    assert.equal(result?.conflict, true, "a 30th Celebration Crystal Lugia must not pass as Aquapolis");
    for (const set of ["Celebrations", "Celebrations: Classic Collection", "30th Celebration", "30th Celebration Classic Collection"])
        assert.notEqual(printingGateForSet({ ...thirtieth, release: "celebrations" }, set, "any")?.conflict, true, `the logo is expected on a ${set} card`);
});

test("a logo seen in one photo beats an absence claim from another, such as the back", () => {
    const reading = { ...originalPrinting(), release: "other" as const, edition: null };
    reading.observations = [...reading.observations,
        { feature: "anniversary-mark", value: "present", photoIndices: [3], evidence: "Close-up shows the Pikachu 30 logo beside the artwork." }];
    assert.equal(printingGateForSet(reading, "Aquapolis", "any")?.conflict, true);
});

test("only a total lack of front views leaves the logo unresolved; ordinary clear fronts pass", () => {
    const clear = { ...originalPrinting(), release: "other" as const, edition: null };
    assert.equal(printingGateForSet(clear, "Aquapolis", "any"), null, "a visible front with no logo is an ordinary original");
    const backOnly = { ...clear, observations: clear.observations.map(item => item.feature === "anniversary-mark"
        ? { ...item, value: "unreadable" as const, evidence: "Only the card back is pictured; the front is never shown." } : item) };
    const unresolved = printingGateForSet(backOnly, "Aquapolis", "any");
    assert.equal(unresolved?.supported, false); assert.equal(unresolved?.conflict, false, "uncertainty is not a conflict");
    assert.equal(printingGateForSet(backOnly, "", "any"), null, "a name-only search has no set to check");
});

test("the Nintendo copyright years settle Base Set editions the shadow cannot", () => {
    const withCopyright = (evidence: string, shadow: "present" | "absent" | "unreadable", stamp: "present" | "absent" | "unreadable" = "absent") => ({
        ...originalPrinting(), edition: null, observations: originalPrinting().observations.map(item =>
            item.feature === "copyright-line" ? { ...item, evidence } : item.feature === "artwork-shadow" ? { ...item, value: shadow }
                : item.feature === "edition-stamp" ? { ...item, value: stamp } : item) });
    const unlimitedLine = "©1995, 96, 98 Nintendo, Creatures, GAMEFREAK. ©1999 Wizards.";
    const earlyLine = "© 1995, 96, 98, 99 Nintendo, Creatures, GAMEFREAK. © 1999 Wizards.";
    assert.equal(baseSetPrintingGate(withCopyright(unlimitedLine, "unreadable"), "unlimited").supported, true, "a sleeve hiding the shadow no longer hides Unlimited");
    assert.equal(baseSetPrintingGate(withCopyright(unlimitedLine, "unreadable", "unreadable"), "unlimited").supported, true, "no 99 means no 1st Edition either");
    assert.equal(baseSetPrintingGate(withCopyright(earlyLine, "unreadable"), "unlimited").conflict, true, "the 99 rules out Unlimited");
    assert.equal(baseSetPrintingGate(withCopyright(earlyLine, "unreadable"), "shadowless").supported, true);
    const shadowOnly = baseSetPrintingGate(withCopyright("©1999 Wizards", "absent"), "unlimited");
    assert.equal(shadowOnly.conflict, false, "a missed shadow alone never greys out a real Unlimited copy");
    assert.equal(shadowOnly.supported, false);
    assert.equal(baseSetPrintingGate(withCopyright(earlyLine, "present"), "unlimited").supported, false, "disagreeing tells stay unsettled");
    assert.equal(baseSetPrintingGate(withCopyright(earlyLine, "present"), "unlimited").conflict, false);
});

test("a PSA label naming original Base Set makes unreadable features unsure, never a rejection", () => {
    const blurred = (value: "absent" | "unreadable") => ({ ...originalPrinting(), confidence: "medium" as const,
        observations: originalPrinting().observations.map(item => item.feature === "expansion-symbol" ? { ...item, value } :
            item.feature === "copyright-line" ? { ...item, evidence: "A small copyright line runs along the bottom edge." } : item) });
    for (const value of ["absent", "unreadable"] as const) {
        assert.equal(baseSetPrintingGate(blurred(value), "unlimited").supported, false, "without the label the photos alone do not settle it");
        assert.equal(baseSetPrintingGate(blurred(value), "unlimited", "front").supported, false);
        assert.equal(baseSetPrintingGate(blurred(value), "unlimited", "label").supported, true, value);
    }
    // The label never outweighs a visible reprint mark or a modern copyright.
    const logo = { ...originalPrinting(), observations: originalPrinting().observations.map(item => item.feature === "anniversary-mark" ? { ...item, value: "present" as const } : item) };
    assert.equal(baseSetPrintingGate(logo, "unlimited", "label").conflict, true);
    const modern = { ...originalPrinting(), observations: originalPrinting().observations.map(item => item.feature === "copyright-line" ? { ...item, evidence: "©2021 Pokémon" } : item) };
    assert.equal(baseSetPrintingGate(modern, "unlimited", "label").supported, false);
    const noCopyright = { ...originalPrinting(), observations: originalPrinting().observations.map(item => item.feature === "copyright-line" ? { ...item, value: "absent" as const } : item) };
    assert.equal(baseSetPrintingGate(noCopyright, "unlimited", "label").supported, false, "a front seen without any copyright line is a contradiction, not an unreadable feature");
    assert.equal(baseSetPrintingGate({ ...originalPrinting(), release: "base-set-2", observations: blurred("unreadable").observations.map(item => ({ ...item, value: item.value === "present" ? "unreadable" as const : item.value })) }, "unlimited", "label").supported, false);
});
