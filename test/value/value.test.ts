import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import { parseConditionPrices, parseSale, parseVolume } from "../../server/value/market-data.ts";
import { checkSales, identityProblem } from "../../server/value/clean.ts";
import { titleCondition, createTitleReader, type TitleRead } from "../../server/value/condition.ts";
import { decidePrintings } from "../../server/value/printing.ts";
import { readRecords, type SaleRecord } from "../../server/value/sale-records.ts";
import { estimateValue } from "../../server/value/estimate.ts";
import { capWeights, priceOn, weightedMedian } from "../../shared/sale-price.ts";
import { mixedPrice, wrongPrices, type CardPrinting, type SoldSale, type ValueTarget } from "../../shared/market-value.ts";

// Recorded PKMNPrices responses for Base Set Charizard (December 2026). No live calls.
const fixture = (name: string) => JSON.parse(fs.readFileSync(new URL(`../fixtures/value/${name}`, import.meta.url), "utf8"));
const printing: CardPrinting = { catalogId: "pkmnprices-12927", cardId: 12927, name: "Charizard", number: "4/102", set: "Base Set", finish: "holo",
    edition: null, variant: "Holofoil", image: null };
const raw = (condition: "NM" | "LP" | "MP" | "HP" | "DMG" | "any"): ValueTarget => ({ kind: "raw", condition });
const psa8: ValueTarget = { kind: "graded", grader: "PSA", grade: "8", qualifier: null };
const TODAY = "2026-12-18";
let nextId = 1;
function sale(price: number, soldOn: string, extra: Partial<SoldSale> = {}): SoldSale {
    const id = nextId++;
    return { id, title: `Charizard 4/102 Base Set Holo ${id}`, price, currency: "USD", soldOn, saleType: "fixed_price", grader: null, grade: null, qualifier: null,
        variant: "Holofoil", attribution: "exact", sellerCountry: "US", url: null, itemId: String(100000000 + id), ...extra };
}

test("a condition score exception requires a complete catalog fraction and an ungraded target", () => {
    const title = "Charizard 4/130 NM Condition: 9/10";
    assert.equal(identityProblem(sale(300, TODAY, { title }), { ...printing, number: "4" }, raw("NM")), "wrong-card");
    assert.equal(identityProblem(sale(300, TODAY, { title: "Charizard 4/102 PSA 8 Condition: 9/10", grader: "PSA", grade: "8" }), printing, psa8), "wrong-card");
});

test("a labeled condition score alongside the correct collector fraction is not another card number", () => {
    const check = (title: string) => checkSales([sale(300, TODAY, { title })], printing, raw("NM"))[0]!;
    const stated = check("Charizard 4/102 Base Set Holo NM Condition: 9/10");
    assert.equal(stated.reason, null);
    assert.equal(stated.condition, "NM");
    const unknown = check("Charizard 4/102 Base Set Holo Condition: 9/10");
    assert.equal(unknown.reason, null);
    assert.equal(unknown.condition, "unknown");
    assert.equal(estimateValue([unknown], raw("NM"), TODAY).salesUsed, 0);
    for (const title of [
        "Charizard 4/102 NM #9/10",
        "Charizard 4/102 NM 7/102 Condition: 9/10",
        "Charizard 4/130 NM Condition: 9/10",
        "Charizard NM Condition: 9/10",
        "Charizard 4/102 1st Edition NM Condition: 9/10",
    ]) assert.equal(check(title).reason, "wrong-card", title);
});

test("parses TCGplayer condition prices and sold sales from recorded responses", () => {
    const prices = parseConditionPrices(fixture("charizard-base-detail.json"), "Holofoil");
    assert.deepEqual(prices.map(row => [row.condition, row.price]), [["NM", 1000.69], ["LP", 520.93], ["MP", 371.21], ["HP", 270.86], ["DMG", 181.63]]);
    assert.deepEqual(parseConditionPrices(fixture("charizard-base-detail.json"), "Reverse Holofoil"), []);
    const sales = fixture("charizard-base-raw.json").data.map(parseSale);
    assert.equal(sales.length, 20);
    assert.deepEqual(sales[0], { id: 180576279, title: "Charizard 4/102 Base Set Holo", price: 325, currency: "USD", soldOn: "2026-12-17", saleType: "fixed_price",
        grader: null, grade: null, qualifier: null, variant: "Holofoil", attribution: "exact", sellerCountry: "US", url: "https://www.ebay.com/itm/800791604910?nordt=true&orig_cvip=true", itemId: "800791604910" });
    const volume = parseVolume(fixture("charizard-base-volume.json"), "Holofoil", false);
    assert.ok(volume.length > 5 && volume.every(day => day.sales >= 0));
    assert.equal(volume.at(-1)!.date, "2026-12-17");
    assert.equal(volume.at(-1)!.sales, 11);
});

test("titles state conditions plainly, and hedges count as the lower one", () => {
    assert.equal(titleCondition("Charizard 4/102 Holo LP/NM"), "LP");
    assert.equal(titleCondition("Charizard Holo Unlimited MP"), "MP");
    assert.equal(titleCondition("Charizard Holo Rare 120 HP Stage 2"), null);
    assert.equal(titleCondition("Charizard HP 120 Holo"), null);
    assert.equal(titleCondition("Charizard Base Set DMG"), "DMG");
    assert.equal(titleCondition("Charizard Base Set Near Mint"), "NM");
    assert.equal(titleCondition("Charizard PSA 8 NM-MT"), null);
    assert.equal(titleCondition("Charizard Base Set Very Good"), "MP");
    assert.equal(titleCondition("Charizard Base Set Excellent"), "LP");
    assert.equal(titleCondition("Charizard Base Set poor condition"), "DMG");
    // A named flaw outranks the grade word beside it.
    assert.equal(titleCondition("Base Set Chansey 3/102 Rare Unlimited 1999 NM (with bend)"), "DMG");
    for (const flaw of ["small crease", "creasing on back", "slight bend", "corner tear", "water damage"])
        assert.equal(titleCondition(`Chansey 3/102 Base Set Near Mint ${flaw}`), "DMG", flaw);
    // A lesser mark withdraws the Near Mint claim without deciding the condition.
    for (const flaw of ["small dent", "light scratches", "stained back"])
        assert.equal(titleCondition(`Chansey 3/102 Base Set NM ${flaw}`), null, flaw);
    assert.equal(titleCondition("Chansey 3/102 Base Set LP small dent"), "LP");
    // A flaw ruled out, or on the holder, says nothing against the card.
    for (const clear of ["no creases", "No Creases or Bends", "no creases/bends/dents", "no visible scratches", "crease-free", "without bends", "never bent", "not damaged", "do not bend", "damaged case"])
        assert.equal(titleCondition(`Chansey 3/102 Base Set NM ${clear}`), "NM", clear);
    assert.equal(titleCondition("Chansey 3/102 Base Set NM no creases but bent corner"), "DMG");
    assert.equal(titleCondition("Chansey 3/102 Base Set no creases"), null);
});

test("a list of what a card doesn't have is read to its end, and a flaw after it still counts", () => {
    for (const denied of ["no folds or creases", "no folds, creases", "no whitening or creases", "no bends, creases or dents", "no bends, dents, or creases", "without creases", "without folds or creases", "w/o marks or creases",
        "crease free", "crease-free", "crease and bend free", "no major folds or creases"]) {
        assert.equal(titleCondition(`Pidgey 57/102 ${denied}`), null, denied);
        assert.equal(titleCondition(`Pidgey 57/102 LP ${denied}`), "LP", denied);
    }
    for (const real of ["no scratches, small crease", "no folds, light crease", "no whitening but creased", "no folds. Crease on back", "no reserve crease", "crease, scratch free"])
        assert.equal(titleCondition(`Pidgey 57/102 NM ${real}`), "DMG", real);
});

test("a pack ripped open doesn't make the card Damaged, and a rip in it does", () => {
    assert.equal(titleCondition("Charizard ex 199/165 pack fresh rip NM"), "NM");
    assert.equal(titleCondition("Umbreon VMAX pack fresh rip"), null);
    assert.equal(titleCondition("Charizard 4/102 small rip"), "DMG");
    assert.equal(titleCondition("Charizard 4/102 ripped"), "DMG");
});

test("a crystal card's own type isn't a misprint, and its 30th Celebration reprint is another card", () => {
    const check = (set: string, title: string) => identityProblem(sale(300, "2026-12-17", { title }), { ...printing, name: "Lugia", number: "149/147", set }, raw("NM"));
    for (const [set, title] of [["Aquapolis", "Crystal Lugia 149/147 Aquapolis Holo"], ["ME: 30th Celebration", "Crystal Lugia 149/147 30th Celebration NM"]] as const) assert.equal(check(set, title), null, title);
    assert.equal(check("Aquapolis", "Crystal Lugia 149/147 30th Celebration NM"), "wrong-card");
    assert.equal(check("ME: 30th Celebration", "2003 Pokemon Aquapolis Crystal Lugia 149/147"), "wrong-card");
    assert.equal(check("Aquapolis", "Lugia 149/147 Aquapolis misprint"), "special-printing");
    // Fossil's crystal error stays apart from the normal card.
    assert.equal(identityProblem(sale(301, "2026-12-17", { title: "Charizard 4/102 crystal error" }), printing, raw("NM")), "special-printing");
});

test("not the card: another number, slabs (words between grader and grade too), lots, trimmed and special printings", () => {
    const check = (title: string, extra: Partial<SoldSale> = {}, read?: TitleRead) => identityProblem(sale(300, "2026-12-17", { title, ...extra }), printing, raw("NM"), read);
    assert.equal(check("Charizard 11/102 Base Set Holo"), "wrong-card");
    // Base Set 2 reprints share the name and are worth far less; "Base 4/102" is still the first set.
    for (const title of ["Pokemon Charizard Holo Base Set II 4", "2000 Pokemon Game Base II #4 Charizard Holo", "Charizard Base 2 #4 Holo"]) assert.equal(check(title), "wrong-card", title);
    assert.equal(check("Charizard Base 4/102 Holo"), null);
    assert.equal(check("ACE Graded Charizard 4/102 Base Set"), "graded-as-raw");
    assert.equal(check("Charizard 4/102 PSA 9 Mint"), "graded-as-raw");
    assert.equal(check("Charizard 4/102 Base Set Holo Rare English 1999 PSA EX 5"), "graded-as-raw");
    assert.equal(check("Charizard 4/102 Base Set Holo Lot of 3"), "lot");
    assert.equal(check("Charizard 4/102 Base Set Holo Japanese"), "other-language");
    assert.equal(check("Charizard 4/102 Proxy Holo"), "altered");
    assert.equal(check("Dark Charizard 4/82 Holo Moderately Played Altered Trimmed"), "wrong-card");
    assert.equal(check("Charizard 4/102 Holo Moderately Played Trimmed"), "altered");
    assert.equal(check("Charizard 4/102 Base Set 4th Print UK"), "special-printing");
    assert.equal(check("Charizard 4/102 Base Set Holo", { grader: "PSA", grade: "8" }), "other-grade");
    assert.equal(check("Charizard ex TAG TEAM Holo 4/102"), null);
    assert.equal(check("Charizard 4/102 Base Set Holo Unlimited LP"), null);
    // The title read catches what the rules miss.
    const read = (extra: Partial<TitleRead>): TitleRead => ({ condition: "unknown", confidence: 0, graded: false, lot: false, altered: false, edition: null, ...extra });
    assert.equal(check("Charizard 4/102 Base Set Holo beauty", {}, read({ graded: true })), "graded-as-raw");
    assert.equal(check("Charizard 4/102 Base Set Holo trio", {}, read({ lot: true })), "lot");
    const slab = (title: string, extra: Partial<SoldSale> = {}) => identityProblem(sale(1200, "2026-12-17", { title, grader: "PSA", grade: "8", ...extra }), printing, psa8);
    assert.equal(slab("Charizard 4/102 PSA 8 NM-MT"), null);
    assert.equal(slab("Charizard 4/102 PSA 9"), "other-grade");
    for (const title of ["Charizard 4/102 PSA 8(OC)", "Charizard 4/102 PSA 8 (ST)", "Charizard 4/102 PSA NM-MT 8 MK"]) assert.equal(slab(title), "other-grade", title);
    for (const title of ["Charizard 4/102 PSA 8 1st print", "Charizard 4/102 PSA 8 of 1999", "Charizard 4/102 PSA 8 St. Louis"]) assert.equal(slab(title), null, title);
    assert.equal(slab("Charizard 4/102 PSA 8", { grade: "9" }), "other-grade");
    assert.equal(identityProblem(sale(9000, "2026-12-17", { grader: "CGC", grade: "10", qualifier: "Pristine" }), printing,
        { kind: "graded", grader: "CGC", grade: "10", qualifier: null }), "other-grade");
});

test("PSA's label wording with no grader named is a slab, and a card number or count beside a condition isn't", () => {
    const problem = (title: string, own = printing) => identityProblem(sale(200, "2026-12-01", { title }), own, raw("NM"));
    for (const title of ["POKEMON 1999 CHARIZARD-HOLO #4 NM 7", "1999 Pokemon Game Charizard Holo #4 Mint 9", "Charizard-Holo #4 GEM MT 10", "Charizard 4/102 GEM MINT MEW 10", "Charizard 4/102 PSA GEM MT 10", "Charizard 4/102 CGC BLUE 9.5", "Charizard 4/102 SPA 10", "Charizard 4/102 DCM Gem Mint 9"]) assert.equal(problem(title), "graded-as-raw", title);
    for (const title of ["Charizard Holo Base Set NM 4/102", "Charizard 4/102 NM 7 pictures ungraded", "Charizard Base Set NM/LP", "Charizard 4/102 Near Mint 1999", "Charizard Gem Mint 4/102"]) assert.equal(problem(title), null, title);
    assert.equal(problem("Pokemon Base Set Hitmonchan Holo NM 7", { ...printing, name: "Hitmonchan", number: "7/102" }), null);
});

test("Shining Charizard: a numbered NM/MT 6 label is not used as an ungraded Near Mint sale", () => {
    const card: CardPrinting = { ...printing, name: "Shining Charizard", number: "107/105", set: "Neo Destiny" };
    const listed = sale(2400, "2026-09-04", { title: "Shining Charizard 107/105 Neo Destiny 2002 Pokemon NM/MT 6 107/105 [eBay]" });
    assert.equal(identityProblem(listed, card, raw("NM")), "graded-as-raw");
    const clean = sale(1701, "2026-11-22", { title: "Shining Charizard 107/105 Neo Destiny Secret Rare Holo Pokemon Card NM" });
    assert.equal(identityProblem(clean, card, raw("NM")), null);
});

const darkCharizard: CardPrinting = { catalogId: "pkmnprices-26320", cardId: 26320, name: "Dark Charizard", number: "4/82", set: "Team Rocket", finish: "holo",
    edition: null, variant: "Unlimited Holofoil", image: null };
const dark = (price: number, title: string, extra: Partial<SoldSale> = {}) => sale(price, "2026-12-10", { title: `Dark Charizard 4/82 ${title}`, variant: null, attribution: "unknown", ...extra });

test("a word in the card's own name or set says nothing about its condition", () => {
    const tears = ["Misty's Tears", "Gym Challenge"];
    for (const title of ["Misty's Tears 118/132 Gym Challenge", "MISTY\u2019S TEARS 118/132 1st Edition", "Mistys Tears 118/132", "Misty Tears - Gym Challenge", "Misty's Tears Pok\u00e9mon Misty's Tears"])
        assert.equal(titleCondition(title, tears), null, title);
    assert.equal(titleCondition("Misty's Tears 118/132 Near Mint", tears), "NM");
    assert.equal(titleCondition("Misty's Tears 118/132 LP", tears), "LP");
    // The same word outside the name is still a flaw.
    assert.equal(titleCondition("Misty's Tears 118/132 NM small tear", tears), "DMG");
    assert.equal(titleCondition("Misty's Tears 118/132 has tears", tears), "DMG");
    assert.equal(titleCondition("Charizard 4/102 Base Set corner tear", ["Charizard", "Base Set"]), "DMG");
    // The catalog's additions to a name aren't in titles, a set's words go too, and a one-word name goes once.
    assert.equal(titleCondition("Poor Clefairy H9 NM", ["Poor Clefairy (H9)", "Aquapolis"]), "NM");
    assert.equal(titleCondition("Mew 5 Bent Horizons NM", ["Mew", "SV: Bent Horizons"]), "NM");
    assert.equal(titleCondition("Torn 5/90 torn", ["Torn", "Base Set"]), "DMG");
    // In the sales a price rests on, too.
    const card: CardPrinting = { ...printing, name: "Misty's Tears", number: "118/132", set: "Gym Challenge", finish: "non-holo", variant: "Unlimited" };
    const sales = [sale(20, "2026-12-10", { title: "Misty's Tears 118/132 Near Mint", variant: "Unlimited" }), sale(9, "2026-12-10", { title: "Misty's Tears 118/132 creased", variant: "Unlimited" })];
    assert.deepEqual(checkSales(sales, card, raw("any")).map(row => row.condition).sort(), ["DMG", "NM"]);
});

test("printing layer: unlabeled sales with a silent title are Unlimited, titles settle the rest both ways", () => {
    const sales = [dark(180, "Holo"), dark(190, "Holo LP"), dark(520, "1st Edition Holo"), dark(200, "Unlimited Holo"), dark(185, "Holo", { variant: "Unlimited Holofoil", attribution: "exact" }),
        dark(500, "Holo", { variant: "1st Edition Holofoil", attribution: "exact" }), dark(210, "Unlimited Holo", { variant: "1st Edition Holofoil", attribution: "exact" }),
        dark(60, "Reverse Holo", { variant: "Reverse Holofoil", attribution: "exact" })];
    const calls = decidePrintings(sales, darkCharizard);
    const call = (index: number) => calls.get(sales[index]!.id);
    assert.deepEqual(call(0), { ok: true, from: "default" });
    assert.deepEqual(call(1), { ok: true, from: "default" });
    assert.deepEqual(call(2), { ok: false, reason: "wrong-card", mismatch: "another-edition" });
    assert.deepEqual(call(3), { ok: true, from: "title" });
    assert.deepEqual(call(4), { ok: true, from: "label" });
    assert.deepEqual(call(5), { ok: false, reason: "wrong-card", mismatch: "another-edition" });
    // A label that contradicts the title goes to the title's printing.
    assert.deepEqual(call(6), { ok: true, from: "title" });
    assert.deepEqual(call(7), { ok: false, reason: "wrong-card", mismatch: "finish" });
    // The 1st Edition printing takes only sales that say so.
    const first = decidePrintings(sales, { ...darkCharizard, edition: "first-edition", variant: "1st Edition Holofoil" });
    assert.deepEqual(first.get(sales[0]!.id), { ok: false, reason: "wrong-card", mismatch: "another-edition" });
    assert.deepEqual(first.get(sales[2]!.id), { ok: true, from: "title" });
    assert.deepEqual(first.get(sales[5]!.id), { ok: false, reason: "wrong-card", mismatch: "another-edition" });
    // A title read names an edition in wording the rules miss.
    const read = decidePrintings([sales[0]!], darkCharizard, () => "first-edition");
    assert.deepEqual(read.get(sales[0]!.id), { ok: false, reason: "wrong-card", mismatch: "another-edition" });
});

test("printing layer: a silent sale that costs like a 1st Edition waits for its record, then counts or not on what that says", () => {
    const sales = [dark(180, "Unlimited"), dark(190, "Unlimited"), dark(200, "Unlimited"), dark(500, "1st Edition"), dark(520, "1st Ed"), dark(540, "First Edition"),
        dark(210, "Holo"), dark(480, "Holo"), dark(480, "Holo 1st Edition")];
    const dear = sales[7]!, call = (edition?: SaleRecord["edition"]) => checkSales(sales, darkCharizard, raw("any"),
        new Map(), edition === undefined ? undefined : new Map([[dear.id, { edition, graded: false }]])).find(row => row.id === dear.id)!;
    assert.deepEqual([call().reason, call().mismatch], ["unclear-printing", "edition-unconfirmed"], "waiting, and it says why");
    assert.equal(call(null).mismatch, "edition-unconfirmed", "a record that names no edition settles nothing");
    assert.equal(call("unlimited").reason, null);
    assert.equal(call("first-edition").reason, "wrong-card");
    assert.equal(checkSales(sales, darkCharizard, raw("any"), new Map(), new Map([[sales[0]!.id, { edition: null, graded: false, shows: "other" as const }]])).find(row => row.id === sales[0]!.id)!.mismatch, "other-in-picture");
    assert.equal(checkSales(sales, darkCharizard, raw("any")).find(row => row.id === sales[6]!.id)!.reason, null, "an ordinary price never waits");
});

test("an old card's sales mixed with its anniversary reprint's: one whose picture shows the reprint is out, and nothing else changes", () => {
    const sales = [1800, 1700, 120, 115, 110, 1750].map(price => dark(price, "Unlimited")), at = (shows: (SaleRecord["shows"])[]) => {
        const records = new Map(shows.flatMap((what, index) => what ? [[sales[index]!.id, { edition: null, graded: false, shows: what }] as const] : []));
        const checked = checkSales(sales, darkCharizard, raw("any"), new Map(), records);
        return sales.map(({ id }) => { const { reason, mismatch } = checked.find(row => row.id === id)!; return reason && `${reason} ${mismatch}`; });
    };
    const reprint = "wrong-card anniversary-reprint";
    assert.deepEqual(at(["this card", undefined, "reprint"]), [null, null, reprint, null, null, null]);
    assert.deepEqual(at(["this card", "this card"]), [null, null, null, null, null, null]);
    assert.deepEqual(at(["this card", "other"]).slice(2), [null, null, null, null]);
});

test("printing layer: eBay's record settles an edition the title and label leave out, and never overrules them", () => {
    const sales = [dark(480, "Holo"), dark(480, "Holo"), dark(480, "Holo"), dark(200, "Unlimited"), dark(500, "1st Edition"), dark(210, "Holo", { variant: "Unlimited Holofoil" })];
    const says = (edition: SaleRecord["edition"], graded = false): SaleRecord => ({ edition, graded });
    const records = new Map([says("first-edition"), says("unlimited"), says(null, true), says("first-edition"), says("unlimited"), says("first-edition")].map((record, index) => [sales[index]!.id, record]));
    const calls = decidePrintings(sales, darkCharizard, undefined, records);
    assert.deepEqual(sales.map(({ id }) => calls.get(id)), [{ ok: false, reason: "wrong-card", mismatch: "another-edition" }, { ok: true, from: "record" }, { ok: true, from: "default" },
        { ok: true, from: "title" }, { ok: false, reason: "wrong-card", mismatch: "another-edition" }, { ok: true, from: "label" }]);
    const checked = checkSales(sales, darkCharizard, raw("any"), new Map(), records), row = (index: number) => checked.find(({ id }) => id === sales[index]!.id)!;
    assert.equal(row(2).reason, "graded-as-raw", "a record that calls the card graded keeps it out of an ungraded price");
    assert.deepEqual([row(1).editionAssumed, checkSales(sales, darkCharizard, raw("any")).find(({ id }) => id === sales[1]!.id)!.editionAssumed], [undefined, true]);
    // No stamp doesn't tell a Shadowless copy from an ordinary one; a picture that shows it does.
    const shadowless = decidePrintings([sales[1]!, sales[2]!], { ...darkCharizard, edition: "shadowless" }, undefined, new Map([[sales[1]!.id, says("unlimited")], [sales[2]!.id, says("shadowless")]]));
    assert.deepEqual([1, 2].map(index => shadowless.get(sales[index]!.id)!.ok), [false, true]);
    // A 1st Edition price takes the seller's own words, not a ticked box.
    const first = decidePrintings(sales, { ...darkCharizard, edition: "first-edition", variant: "1st Edition Holofoil" }, undefined, records);
    assert.equal(first.get(sales[0]!.id)!.ok, false);
});

test("a saved record is used only when it is whole", async () => {
    const saved = new Map<number, unknown>([[1, { edition: "unlimited", graded: false }], [2, { edition: "2nd", graded: false }], [3, { edition: null, graded: true }], [4, null], [5, { edition: "unlimited" }]]);
    assert.deepEqual(await readRecords([1, 2, 3, 4, 5], async () => saved), new Map([[1, { edition: "unlimited", graded: false }], [3, { edition: null, graded: true }]]));
});

test("Shadowless pricing rejects conflicting titles even with the catalog's Unlimited label", () => {
    const card: CardPrinting = { ...printing, set: "Base Set (Shadowless)", edition: "shadowless", variant: "Unlimited Holofoil" };
    const row = (label: string, price: number) => sale(price, TODAY, { title: `Charizard 4/102 NM ${label}`, variant: card.variant });
    const sales = [row("Not Shadowless", 80), row("Non-Shadowless", 85), row("Unlimited", 90),
        row("Shadowless Unlimited", 500), row("No Shadow", 500), row("", 500)];
    const checked = checkSales(sales, card, raw("NM"));
    const estimate = estimateValue(checked, raw("NM"), TODAY);
    assert.equal(estimate.salesUsed, 3);
    assert.equal(estimate.price, 500);
    for (const s of sales.slice(0, 3)) assert.equal(checked.find(x => x.id === s.id)?.mismatch, "another-edition");
});

test("printing layer: Shadowless takes an unlabeled sale only when its title says Shadowless", () => {
    const shadowless: CardPrinting = { ...printing, catalogId: "pkmnprices-19079", cardId: 19079, name: "Blastoise", number: "2/102", set: "Base Set (Shadowless)", edition: "shadowless", variant: "Unlimited Holofoil" };
    const unlabeled = (title: string) => sale(500, "2026-12-10", { title, variant: null, attribution: "unknown" });
    const sales = [unlabeled("Shadowless Blastoise 2/102 Holo NM"), unlabeled("Blastoise 2/102 Holo Base Set"), unlabeled("1st Edition Shadowless Blastoise 2/102")];
    const calls = decidePrintings(sales, shadowless);
    assert.deepEqual(calls.get(sales[0]!.id), { ok: true, from: "title" });
    assert.deepEqual(calls.get(sales[1]!.id), { ok: false, reason: "unclear-printing" });
    assert.deepEqual(calls.get(sales[2]!.id), { ok: false, reason: "wrong-card", mismatch: "another-edition" });
});

test("the same title selling again for less still counts (no seller to tell a relist apart); duplicates count once; a sale needs its listing link", () => {
    const first = sale(900, "2026-12-01", { title: "1999 Charizard Holo Base Set 4/102 PSA 8 NM-MT Gem", saleType: "auction", grader: "PSA", grade: "8" });
    const again = sale(600, "2026-12-09", { title: "1999 Charizard Holo Base Set 4/102 PSA 8 NM-MT Gem", saleType: "auction", grader: "PSA", grade: "8" });
    const checked = checkSales([first, again], printing, psa8);
    assert.ok(checked.every(item => item.counted));
    assert.equal(parseSale({ id: 5, title: "Charizard 4/102", price: 10, currency: "USD", sold_at: "2026-12-01", variant: null }), null);

    const fixed = [100, 105, 98, 102].map((price, i) => sale(price, `2026-12-1${i}`, { title: `Charizard 4/102 NM copy ${i}` }));
    const twice = sale(101, "2026-12-16", { itemId: fixed[0]!.itemId, title: "Charizard 4/102 NM same item" });
    const raws = checkSales([...fixed, twice], printing, raw("NM"));
    // Newest first: the later copy of the same item counts, the earlier one is the duplicate.
    assert.equal(raws.find(item => item.id === fixed[0]!.id)!.reason, "duplicate");
    assert.equal(raws.find(item => item.id === twice.id)!.counted, true);
});

test("each raw sale gets a condition: the title's words, else the read, else unknown; sellers abroad only go when US sales are plenty", () => {
    const reads = new Map<number, TitleRead>();
    const lp = sale(400, "2026-12-10", { title: "Charizard 4/102 Holo LP" });
    const hinted = sale(380, "2026-12-10", { title: "Charizard 4/102 Holo light wear" });
    const silent = sale(300, "2026-12-10", { title: "Charizard 4/102 Holo" });
    reads.set(hinted.id, { condition: "LP", confidence: 0.7, graded: false, lot: false, altered: false, edition: null });
    const abroad = sale(320, "2026-12-10", { sellerCountry: "GB" }), blank = sale(330, "2026-12-10", { sellerCountry: null });
    const checked = checkSales([lp, hinted, silent, abroad, blank], printing, raw("NM"), reads);
    const of = (item: SoldSale) => checked.find(other => other.id === item.id)!;
    assert.deepEqual([of(lp).condition, of(lp).conditionFrom], ["LP", "title"]);
    assert.deepEqual([of(hinted).condition, of(hinted).conditionFrom], ["LP", "read"]);
    assert.deepEqual([of(silent).condition, of(silent).conditionFrom], ["unknown", null]);
    assert.ok(checked.every(item => item.counted), "too few US sales to leave anyone out");
    const many = Array.from({ length: 20 }, (_, i) => sale(300 + i, "2026-12-11"));
    const plenty = checkSales([...many, abroad, blank], printing, raw("any"));
    estimateValue(plenty, raw("any"), TODAY);
    assert.equal(plenty.find(item => item.id === abroad.id)!.reason, "foreign-seller");
    assert.equal(plenty.find(item => item.id === blank.id)!.counted, true);
});

test("a thin NM sample keeps explicit international matches and ignores generic praise", () => {
    const domestic = Array.from({ length: 20 }, () => sale(300, "2026-12-11", { title: "Charizard 4/102 LP" }));
    const vague = sale(440, "2026-12-13", { title: "Charizard 4/102 Nice!" });
    const abroad = sale(342.06, "2026-12-09", { title: "Charizard 4/102 Near Mint", sellerCountry: "AU" });
    const nm = sale(500, "2026-12-14", { title: "Charizard 4/102 NM" });
    const reads = new Map<number, TitleRead>([[vague.id, { condition: "NM", confidence: 0.6, lot: false, graded: false, altered: false, edition: null }]]);
    const checked = checkSales([...domestic, vague, abroad, nm], printing, raw("NM"), reads);
    const estimate = estimateValue(checked, raw("NM"), TODAY, reads);
    assert.deepEqual(checked.filter(row => row.counted).map(row => row.id), [nm.id, abroad.id]);
    assert.equal(checked.find(row => row.id === vague.id)?.condition, "unknown");
    assert.equal(estimate.price, 421.03);
});

test("weights: no sale over a tenth (1.5 equal shares when few), and a weighted median", () => {
    const capped = capWeights([10, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1, 1]);
    const total = capped.reduce((sum, weight) => sum + weight, 0);
    assert.ok(capped.every(weight => weight / total <= 0.1 + 1e-9));
    const few = capWeights([5, 1, 1, 1]);
    assert.ok(few[0]! / few.reduce((sum, weight) => sum + weight, 0) <= 1.5 / 4 + 1e-9);
    assert.equal(weightedMedian([{ price: 10, weight: 1 }, { price: 20, weight: 1 }]), 15);
    assert.equal(weightedMedian([{ price: 10, weight: 1 }, { price: 20, weight: 3 }]), 20);
});

test("one kind of sale and the chart's last day are priced the way the value is", () => {
    const reads = new Map<number, TitleRead>();
    const rows = Array.from({ length: 24 }, (_, i) => sale(300 + i * 7 % 60, `2026-12-${String(1 + i % 17).padStart(2, "0")}`, { title: `Charizard 4/102 ${i % 5 ? "LP" : "nice"} ${i}`,
        saleType: i % 6 === 0 ? null : i % 3 ? "fixed_price" : "auction", sellerCountry: i % 7 ? "US" : "CA" }));
    for (const row of rows) if (/nice/.test(row.title)) reads.set(row.id, { condition: "LP", confidence: 0.8, lot: false, graded: false, altered: false, edition: null });
    for (const target of [raw("LP"), raw("any")]) {
        const checked = checkSales(rows, printing, target, reads), estimate = estimateValue(checked, target, TODAY, reads);
        assert.deepEqual(priceOn(checked.filter(row => row.counted), TODAY), { price: estimate.price, count: estimate.salesUsed });
    }
    const checked = checkSales(rows, printing, raw("LP"), reads);
    estimateValue(checked, raw("LP"), TODAY, reads);
    const auctions = checked.filter(row => row.counted && row.saleType === "auction");
    const alone = auctions.map(row => ({ ...row }));
    assert.equal(priceOn(auctions, TODAY)!.price, estimateValue(alone, raw("LP"), TODAY, reads).price);
    assert.equal(priceOn(auctions, "2026-11-01"), null);
});

test("a specific condition uses only matching sales; any condition mixes raw prices", () => {
    const make = () => [...Array.from({ length: 12 }, (_, i) => sale(400 + i, "2026-12-1" + (i % 8), { title: `Charizard 4/102 LP ${i}` })),
        ...Array.from({ length: 12 }, (_, i) => sale(320 + i, "2026-12-1" + (i % 8), { title: `Charizard 4/102 MP ${i}` })),
        ...Array.from({ length: 30 }, (_, i) => sale(300 + i, "2026-12-0" + (1 + i % 9), { title: `Charizard 4/102 Holo ${i}` }))];
    const value = (target: ValueTarget) => estimateValue(checkSales(make(), printing, target), target, TODAY);
    const nm = value(raw("NM")), lp = value(raw("LP")), mp = value(raw("MP")), any = value(raw("any"));
    assert.equal(nm.price, null, "no Near Mint sales must not produce a Near Mint price");
    assert.ok(lp.price! > mp.price!, `${lp.price} ${mp.price}`);
    assert.ok(lp.price! > 380 && lp.price! < 440, String(lp.price));
    assert.equal(nm.inCondition, 0);
    assert.equal(lp.estimated, false);
    assert.match(lp.basis, /^From 12 sales listed as Lightly Played in the last 180 days$/);
    assert.ok(any.price! > 300 && any.price! < 360, String(any.price));
    assert.equal(any.scale, 1);
    const checked = checkSales(make(), printing, raw("NM"));
    estimateValue(checked, raw("NM"), TODAY);
    assert.ok(checked.every(item => !item.counted && item.reason === "other-condition"));
    const mixed = checkSales([...make(), sale(520, "2026-12-15", { title: "Charizard 4/102 NM" }),
        sale(25, "2026-12-14", { title: "Charizard 4/102 damaged" })], printing, raw("NM"));
    const onlyNm = estimateValue(mixed, raw("NM"), TODAY);
    assert.equal(onlyNm.price, 520);
    assert.equal(onlyNm.salesUsed, 1);
    assert.equal(onlyNm.estimated, true);
    assert.deepEqual(mixed.filter(item => item.counted).map(item => item.condition), ["NM"]);
});

test("Base Set Charizard PSA 8 from recorded sales, and nothing at all gives no number", () => {
    const slabs = checkSales(fixture("charizard-base-psa8.json").data.map(parseSale), printing, psa8);
    const graded = estimateValue(slabs, psa8, TODAY);
    assert.ok(graded.price! > 1100 && graded.price! < 1350, String(graded.price));
    assert.match(graded.basis, /^From \d+ sales of PSA 8 in the last \d+ days$/);
    // The two UK fourth-print copies at $5,000 never count.
    assert.ok(slabs.filter(item => item.price >= 4999).every(item => item.reason === "special-printing"));
    const nothing = estimateValue([], psa8, TODAY);
    assert.equal(nothing.price, null);
});

test("rules without AI: autographs, sketches and sealed packs aren't the card", () => {
    const psa10: ValueTarget = { kind: "graded", grader: "PSA", grade: "10", qualifier: null };
    const slab = (title: string) => sale(5000, "2026-12-01", { title, grader: "PSA", grade: "10" });
    assert.equal(identityProblem(slab("1999 Charizard 4/102 BASE PSA 10 Auto MITSUHIRO ARITA Big Head Sketch"), printing, psa10), "altered");
    assert.equal(identityProblem(slab("1999 POKEMON BASE SET LONG PACK CHARIZARD PSA 10"), printing, psa10), "lot");
    assert.equal(identityProblem(slab("Charizard Base Set Booster Pack Art PSA 10"), printing, psa10), "lot");
    // "Pack fresh" describes a card straight from a pack: still the card.
    assert.equal(identityProblem(sale(400, "2026-12-01", { title: "Charizard 4/102 Base Set Holo pack fresh NM" }), printing, raw("NM")), null);
});

test("title reads: saved ones are reused, the rest go in batches, and a failed read leaves those sales unknown", async () => {
    const saved = new Map<number, Record<string, TitleRead>>(), older = new Map<string, TitleRead>(), asked: number[] = [], card = { cardId: 1 };
    let writes = 0;
    const reader = createTitleReader({
        ask: async titles => { asked.push(titles.length); return { sales: titles.map(item => ({ id: item.id, condition: "LP", confidence: 0.8, graded: false, lot: false, altered: false, edition: "unstated" })) }; },
        load: async cardId => saved.get(cardId) ?? null, save: async (cardId, value) => { writes++; saved.set(cardId, value); },
        read: async keys => keys.map(key => older.get(key) ?? null) });
    const sales = Array.from({ length: 45 }, (_, i) => ({ id: 1000 + i, title: `Charizard ${i}` }));
    const first = await reader(sales, undefined, card);
    assert.deepEqual(asked, [20, 20, 5]);
    assert.equal(first.reads.get(1000)!.condition, "LP");
    assert.equal(first.reads.get(1000)!.edition, null);
    const again = await reader(sales, undefined, card);
    assert.deepEqual(asked, [20, 20, 5]);
    assert.equal(again.reads.size, 45);
    assert.equal(writes, 1, "one record for the card, not one per sale");
    // A read saved per sale by an earlier version is used, and moves into the card's record. Just-bought sales can't have one.
    older.set("value-title-read:v1:2000", first.reads.get(1000)!);
    assert.equal((await reader([{ id: 2000, title: "y" }], undefined, card)).reads.size, 1);
    assert.deepEqual(asked, [20, 20, 5]);
    await reader([{ id: 2000, title: "y" }], undefined, card);
    assert.ok(saved.get(1)![2000] && saved.get(1)![1000]);
    older.set("value-title-read:v1:2001", first.reads.get(1000)!);
    await reader([{ id: 2001, title: "z" }], undefined, { ...card, fresh: true });
    assert.deepEqual(asked, [20, 20, 5, 1]);
    const broken = createTitleReader({ ask: async () => { throw new Error("paused"); }, load: async () => null, save: async () => {}, read: async keys => keys.map(() => null) });
    const failed = await broken([{ id: 1, title: "x" }], undefined, card);
    assert.equal(failed.failed, true);
    assert.equal(failed.reads.size, 0);
});

test("audit fixes: hit points don't hide a condition, another Pokemon under an edition word is another card, a mix needs every price, the newest TCGplayer row wins", () => {
    assert.equal(titleCondition("Charizard 120 HP holo HP condition"), "HP");
    assert.equal(titleCondition("Charizard HP 120 heavily played"), "HP");
    assert.equal(titleCondition("Charizard 120 HP holo"), null);
    assert.equal(titleCondition("Charizard 4/102 HP"), "HP");
    assert.equal(titleCondition("Raichu HP 14/102"), "HP");
    const first: CardPrinting = { ...printing, edition: "first-edition", variant: "1st Edition Holofoil" };
    const venusaur = sale(400, "2026-12-01", { title: "1999 Pokemon 1st Edition Venusaur Holo", variant: null, attribution: "unknown" });
    const charizard = sale(9000, "2026-12-01", { title: "1999 Pokemon 1st Edition Charizard Holo", variant: null, attribution: "unknown" });
    const calls = decidePrintings([venusaur, charizard], first);
    assert.deepEqual(calls.get(venusaur.id), { ok: false, reason: "wrong-card", mismatch: "not-named" });
    assert.equal(calls.get(charizard.id)!.ok, true);
    assert.equal(mixedPrice([{ condition: "NM", price: 100 }], { NM: 0.6, DMG: 0.4 }), null);
    assert.equal(mixedPrice([{ condition: "NM", price: 100 }, { condition: "DMG", price: 40 }], { NM: 0.6, DMG: 0.4 }), 76);
    const detail = { prices: [
        { source: "tcgplayer", currency: "USD", condition: "Near Mint", variant: "Holofoil", market_price: 900, created_at: "2026-12-01T00:00:00Z" },
        { source: "tcgplayer", currency: "USD", condition: "Near Mint", variant: "Holofoil", market_price: 1000, created_at: "2026-12-18T00:00:00Z" }] };
    assert.equal(parseConditionPrices(detail, "Holofoil")[0]!.price, 1000);
});

test("the fewest prices that keep the rest in step with each other are marked, whichever way they are off", () => {
    const wrong = (values: [string, number][], sold: [string, number | null, number][] = []) => wrongPrices(values.map(([condition, price]) => ({ condition, price })) as Parameters<typeof wrongPrices>[0],
        sold.map(([condition, price, salesUsed]) => ({ condition, price, salesUsed })) as Parameters<typeof wrongPrices>[1]);
    assert.deepEqual(wrong([["NM", 3699.99], ["LP", 4799.87], ["MP", 470], ["HP", 294], ["DMG", 246]]), ["NM", "LP"]);
    assert.deepEqual(wrong([["DMG", 1], ["HP", 80], ["MP", 100], ["LP", 120], ["NM", 200]]), ["DMG"]);
    assert.deepEqual(wrong([["NM", 900], ["LP", 100]]), ["NM"]);
    assert.deepEqual(wrong([["DMG", 246], ["HP", 294], ["MP", 470], ["LP", 640], ["NM", 799.68]]), []);
    assert.deepEqual(wrong([["NM", 300], ["LP", 246], ["MP", 244], ["HP", 285]]), []);
    assert.deepEqual(wrong([["NM", 300]]), []);
    assert.deepEqual(wrong([]), []);
    // One price in the middle, too high or too low, is marked alone.
    assert.deepEqual(wrong([["NM", 800], ["LP", 640], ["MP", 4800], ["HP", 294], ["DMG", 246]]), ["MP"]);
    assert.deepEqual(wrong([["NM", 800], ["LP", 6400], ["MP", 470], ["HP", 294], ["DMG", 246]]), ["LP"]);
    assert.deepEqual(wrong([["NM", 80], ["LP", 640], ["MP", 470], ["HP", 294], ["DMG", 246]]), ["NM"]);
    // A real card: Heavily Played stood at $48 for months, below Damaged, and was later corrected to $185.
    assert.deepEqual(wrong([["NM", 350], ["LP", 174.97], ["MP", 225], ["HP", 48.24], ["DMG", 85.85]]), ["HP"]);
    // The widest real gap from Near Mint to Damaged in a year was nine times.
    assert.deepEqual(wrong([["NM", 900], ["DMG", 100]]), []);
});

test("a price far over what copies sell for on eBay is marked, once enough have sold", () => {
    const wrong = (price: number, sold: number | null, salesUsed: number) => wrongPrices([{ condition: "NM", price }], [{ condition: "any", price: 1, salesUsed: 50 }, { condition: "NM", price: sold, salesUsed }]);
    assert.deepEqual(wrong(3700, 800, 3), ["NM"]);
    assert.deepEqual(wrong(3700, 800, 2), [], "two sales say too little");
    assert.deepEqual(wrong(3700, null, 0), []);
    assert.deepEqual(wrong(1600, 800, 30), [], "twice the sales is still possible");
    assert.deepEqual(wrong(20, 4, 30), [], "a few dollars either way is not a mistake");
    // The price sales overrule no longer counts against the others.
    assert.deepEqual(wrongPrices([{ condition: "NM", price: 900 }, { condition: "LP", price: 700 }, { condition: "MP", price: 100 }], [{ condition: "NM", price: 200, salesUsed: 9 }, { condition: "LP", price: 150, salesUsed: 9 }]), ["NM", "LP"]);
});

test("words that only look like a lot, a slab or a special printing don't leave a sale out", () => {
    const problem = (title: string, card: Partial<CardPrinting> = {}) => identityProblem(sale(5, TODAY, { title }), { ...printing, ...card }, raw("any"));
    const garchomp = { name: "Garchomp C LV.X", number: "145/147", set: "Celebrations: Classic Collection" };
    assert.equal(problem("Garchomp C LV.X 145/147 Celebrations: Classic Collection Holo NM", garchomp), null);
    assert.equal(problem("Garchomp C LV X #145 Celebrations NM", garchomp), null);
    assert.equal(problem("Mega Charizard X ex 13/94 NM", { name: "Mega Charizard X ex", number: "13/94", set: "ME02: Phantasmal Flames" }), null);
    assert.equal(problem("1x Charizard 4/102 Base Set"), null);
    assert.equal(problem("Charizard 4/102 PSA 10 Contender!"), null);
    assert.equal(problem("Steelix 15/111 Metal Type Neo Genesis", { name: "Steelix", number: "15/111", set: "Neo Genesis" }), null);
    assert.equal(problem("Metal Energy 159/162", { name: "Metal Energy", number: "159/162", set: "XY - BREAKthrough" }), null);
    assert.equal(problem("Lapras 10/62 Fossil 1999-2000 NM", { name: "Lapras", number: "10/62", set: "Fossil" }), null);
    assert.equal(problem("Machamp 8/102 1st Edition Stamp", { name: "Machamp", number: "8/102" }), null);
    // The real ones still do.
    for (const title of ["4x Charizard 4/102", "Charizard 4/102 x4", "Charizard 4/102 x 10", "11x Charizard"]) assert.equal(problem(title), "lot", title);
    for (const title of ["3 x Garchomp C LV.X 145/147", "Garchomp C LV.X x2"]) assert.equal(problem(title, garchomp), "lot", title);
    assert.equal(problem("4 x Mega Charizard X ex 13/94", { name: "Mega Charizard X ex", number: "13/94", set: "ME02: Phantasmal Flames" }), "lot");
    assert.equal(problem("Garchomp C LV.X 145/147 AGS Mint+ 9.5", garchomp), "graded-as-raw");
    assert.equal(problem("Charizard 4/102 PSA 9 candidate for crossover"), "graded-as-raw");
    assert.equal(problem("Dark Charizard 4/102 Holo NM Grade 6"), "graded-as-raw");
    for (const title of ["Charizard High Grade 4/102 Near Mint", "Charizard 4/102 Near Mint could grade 10", "Charizard 4/102 NM grade 9 potential", "Charizard 4/102 NM ungraded grade 9", "Charizard 4/102 NM - Grade 8+", "Charizard 4/102 Near Mint FoilSnap grade 8"]) assert.equal(problem(title), null, title);
    assert.equal(problem("Charizard 4/102 PSA 10"), "graded-as-raw");
    assert.equal(problem("Charizard 4/102 Gold Metal Card"), "altered");
    assert.equal(problem("Charizard 4/102 1999-2000 UK"), "special-printing");
    assert.equal(problem("Charizard 4/102 Stamped"), "special-printing");
});

test("foreign copies, numbered CGC labels and cosmos foils are told from the card", () => {
    const problem = (title: string, card: Partial<CardPrinting> = {}) => identityProblem(sale(5, TODAY, { title }), { ...printing, ...card }, raw("any"));
    for (const title of ["Umbreon 13/75 Neo Discovery DE MP", "Umbreon 13/75 ITA", "Snorlax Dutch 27/64", "Umbreon ex ブラッキー"]) assert.equal(problem(title, { name: "Umbreon", number: title.match(/\d+\/\d+/)?.[0] ?? "1/1" }), "other-language", title);
    assert.equal(problem("DARK CHARIZARD COUP DE GRACE 4/102"), null);
    for (const title of ["CGC NM 8 Charizard 4/102", "Charizard 4/102 CGC NM/M 8", "Charizard 4/102 CGC EX/NM 6"]) assert.equal(problem(title), "graded-as-raw", title);
    assert.equal(problem("Charizard 4/102 CGC NM/Mint+ 8.5"), "graded-as-raw");
    assert.equal(problem("Charmander 4/102 Cosmos Holo", { finish: "reverse-holo" }), "special-printing");
    assert.equal(problem("Charizard 4/102 Cosmos Holo"), null);
});

test("Aquapolis Lugia requires an original photo even when the record store is unavailable", () => {
    const lugia = { ...printing, name: "Lugia", cardId: 15587, catalogId: "pkmnprices-15587", number: "149/147", set: "Aquapolis" };
    const rows = [120, 1800, 120].map(price => sale(price, TODAY, { title: "2003 Aquapolis Crystal Lugia 149/147 NM" }));
    assert.ok(checkSales(rows, lugia, raw("any")).every(row => !row.counted && !row.graph));
    const records = new Map<number, SaleRecord>([[rows[0]!.id, { edition: null, graded: false, shows: "reprint" }],
        [rows[2]!.id, { edition: null, graded: false, shows: "this card" }]]);
    assert.deepEqual(checkSales(rows, lugia, raw("any"), new Map(), records).filter(row => row.counted).map(row => row.id), [rows[2]!.id]);
});
