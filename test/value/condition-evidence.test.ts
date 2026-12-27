import assert from "node:assert/strict";
import test from "node:test";
import { agreement, conditionFromEvidence, ENOUGH_CHECKED, learnChances, type CheckedSignal, type SaleEvidence } from "../../server/value/condition-evidence.ts";

const TITLE = "Pidgey 57/102 Base Set";
const both = (condition: "NM" | "LP" | "MP" | "HP" | "DMG") => ({ condition, front: true, back: true, verified: true });
/** Made-up checked sales of one signal, spread over `cards` cards. */
const checked = (signal: string, truths: Partial<Record<CheckedSignal["truth"], number>>, cards = 6): CheckedSignal[] =>
    Object.entries(truths).flatMap(([truth, count]) => Array.from({ length: count }, () => ({ signal, truth: truth as CheckedSignal["truth"] })))
        .map((item, index) => ({ ...item, card: `card-${index % cards}` }));
/** The same object, but reading any other field than these fails the test. */
const only = <T extends object>(value: T, fields: string[]) => new Proxy(value, {
    get(target, key) { assert.ok(fields.includes(String(key)), `read ${String(key)}`); return Reflect.get(target, key); },
    ownKeys() { throw new Error("read every field"); },
});

test("the price can't enter: it is never read, and dollar amounts in the seller's words change nothing", () => {
    const fields = ["title", "names", "photos", "field", "notes", "titleRead"], field = "Lightly played (Excellent)";
    for (const price of [0.5, 40, 9_000]) {
        const sale = only({ title: TITLE, field, price, soldPrice: price, total: price }, fields);
        assert.deepEqual(conditionFromEvidence(sale), conditionFromEvidence({ title: TITLE, field }));
        assert.deepEqual(conditionFromEvidence({ title: `${TITLE} $${price} clean`, notes: [`Paid US $${price}, whitening on the back`] }),
            conditionFromEvidence({ title: `${TITLE} clean`, notes: ["Paid, whitening on the back"] }));
    }
    const priced = checked("field:LP", { LP: 3 }).map((item, index) => only({ ...item, price: index }, ["card", "signal", "truth"]));
    assert.deepEqual(learnChances(priced), learnChances(checked("field:LP", { LP: 3 })));
});

test("each rung sets the condition when nothing stronger is there", () => {
    const cases: [SaleEvidence, string, string][] = [
        [{ title: TITLE, photos: both("MP") }, "photos", "MP"],
        [{ title: TITLE, field: "Near mint or better" }, "field", "NM"],
        [{ title: TITLE, field: "Moderately played (Very good)" }, "field", "MP"],
        [{ title: TITLE, field: "Heavily played (Poor)" }, "field", "HP"],
        [{ title: `${TITLE} LP` }, "title", "LP"],
        [{ title: `${TITLE} Heavy Played` }, "title", "HP"],
        [{ title: `${TITLE} DM` }, "title", "DMG"],
        [{ title: TITLE, notes: ["Small crease on the back"] }, "defects", "DMG"],
        [{ title: TITLE, notes: ["Light scratches on the front"] }, "defects", "unknown"],
        [{ title: TITLE, notes: ["Whitening along the bottom edge"] }, "defects", "unknown"],
        [{ title: `${TITLE} very clean` }, "wording", "unknown"],
        [{ title: TITLE, titleRead: { condition: "NM", confidence: 0.6 } }, "wording", "unknown"],
        [{ title: TITLE }, "none", "unknown"],
    ];
    for (const [evidence, rung, condition] of cases) {
        const answer = conditionFromEvidence(evidence);
        assert.deepEqual([answer.rung, answer.condition], [rung, condition], JSON.stringify(evidence));
    }
});

test("the strongest evidence wins and the rest is kept", () => {
    const all: SaleEvidence = { title: `${TITLE} LP`, photos: both("DMG"), field: "Near mint or better", notes: ["Crease on the front"] };
    assert.deepEqual(conditionFromEvidence(all).seen.map(item => item.signal), ["photos:DMG", "field:NM", "title:LP", "defects:broken"]);
    assert.equal(conditionFromEvidence(all).condition, "DMG");
    assert.equal(conditionFromEvidence({ ...all, photos: null }).condition, "NM");
    assert.equal(conditionFromEvidence({ ...all, photos: null, field: null }).condition, "LP");
    assert.equal(conditionFromEvidence({ ...all, photos: null, field: null, title: TITLE }).condition, "DMG");
});

test("photos of one side, or not of this copy, are recorded but don't decide", () => {
    for (const photos of [{ ...both("DMG"), back: false }, { ...both("DMG"), front: false }, { ...both("DMG"), verified: false }]) {
        const answer = conditionFromEvidence({ title: `${TITLE} NM`, photos });
        assert.deepEqual([answer.rung, answer.condition], ["title", "NM"]);
        assert.deepEqual(answer.seen[0], { rung: "photos", signal: "photos:DMG in part", says: "DMG", counts: false });
        assert.deepEqual(answer.conflicts, [{ signals: ["photos:DMG in part", "title:NM"], says: ["DMG", "NM"] }]);
        assert.equal(conditionFromEvidence({ title: TITLE, photos }).condition, "unknown");
    }
});

test("every disagreement is reported", () => {
    const says = (evidence: SaleEvidence) => conditionFromEvidence(evidence).conflicts.map(item => item.signals.join(" / "));
    assert.deepEqual(says({ title: `${TITLE} NM`, photos: both("MP"), field: "Lightly played (Excellent)" }),
        ["photos:MP / field:LP", "photos:MP / title:NM", "field:LP / title:NM"]);
    assert.deepEqual(says({ title: `${TITLE} LP`, field: "Lightly played (Excellent)" }), []);
    assert.deepEqual(says({ title: TITLE, field: "Near mint or better", notes: ["Dent on the back"] }), ["field:NM / defects:marked"]);
    // eBay's field has no Damaged, so its lowest choice doesn't contradict one.
    assert.deepEqual(says({ title: `${TITLE} damaged`, field: "Heavily played (Poor)" }), []);
    assert.deepEqual(says({ title: `${TITLE} damaged`, field: "Lightly played (Excellent)" }), ["field:LP / title:DMG"]);
});

test("how often two sources agree is counted only where both name a condition", () => {
    const answers = [{ title: `${TITLE} LP`, field: "Lightly played (Excellent)" }, { title: `${TITLE} NM`, field: "Lightly played (Excellent)" }, { title: `${TITLE} damaged`, field: "Heavily played (Poor)" },
        { title: TITLE, field: "Near mint or better" }, { title: `${TITLE} NM` }].map(sale => conditionFromEvidence(sale));
    assert.deepEqual(agreement(answers, "field", "title"), { sales: 3, same: 2 });
    assert.deepEqual(agreement(answers, "photos", "title"), { sales: 0, same: 0 });
});

test("the title rules' own care is kept: hit points, negations and holders say nothing", () => {
    for (const title of [`${TITLE} 40 HP`, `${TITLE} HP 40`, `${TITLE} no creases`, `${TITLE} damaged case`])
        assert.equal(conditionFromEvidence({ title }).condition, "unknown", title);
    for (const note of ["No whitening or dents", "No creases, dents or whitening", "Free of scratches"])
        assert.equal(conditionFromEvidence({ title: TITLE, notes: [note] }).rung, "none", note);
    assert.equal(conditionFromEvidence({ title: TITLE, notes: ["No creases. Whitening on the back"] }).seen[0]?.signal, "defects:worn");
});

test("chances come from checked sales alone, and loose words stay unknown however many were checked", () => {
    const table = learnChances([...checked("wording:clean", { NM: 12, LP: 6, MP: 2 }), ...checked("defects:worn", { NM: 12, LP: 6, MP: 2 }),
        ...checked("field:HP", { MP: 5, HP: 5, DMG: 10 })]);
    const answer = conditionFromEvidence({ title: `${TITLE} clean` }, table);
    assert.equal(answer.condition, "unknown");
    assert.equal(answer.chances, null);
    assert.deepEqual(answer.checked, { signal: "wording:clean", sales: 20, cards: 6 });
    const worn = conditionFromEvidence({ title: TITLE, notes: ["Whitening along the bottom edge"] }, table);
    assert.deepEqual([worn.condition, worn.chances], ["unknown", { NM: 0.6, LP: 0.3, MP: 0.1, HP: 0, DMG: 0, heavyOrDamaged: 0 }]);
    const heavy = conditionFromEvidence({ title: TITLE, field: "Heavily played (Poor)" }, table);
    assert.deepEqual([heavy.condition, heavy.chances?.DMG], ["HP", 0.5]);
});

test("too few checked sales, or too few cards, give no chances and say how many there were", () => {
    for (const [rows, cards] of [[ENOUGH_CHECKED.sales - 1, ENOUGH_CHECKED.cards], [200, ENOUGH_CHECKED.cards - 1]] as const) {
        const answer = conditionFromEvidence({ title: TITLE, notes: ["Whitening along the bottom edge"] }, learnChances(checked("defects:worn", { NM: rows }, cards)));
        assert.equal(answer.chances, null);
        assert.deepEqual(answer.checked, { signal: "defects:worn", sales: rows, cards });
    }
    assert.deepEqual(conditionFromEvidence({ title: `${TITLE} LP` }).checked, { signal: "title:LP", sales: 0, cards: 0 });
});

test("a source that can't tell heavily played from damaged leaves that part unsplit", () => {
    const table = learnChances(checked("title:HP", { MP: 5, "HP/DMG": 15 }));
    const { chances } = conditionFromEvidence({ title: `${TITLE} HP` }, table);
    assert.deepEqual([chances?.MP, chances?.HP, chances?.DMG, chances?.heavyOrDamaged], [0.25, 0, 0, 0.75]);
});

test("nothing known is unknown: no chances, no conflicts", () => {
    assert.deepEqual(conditionFromEvidence({ title: TITLE, field: "Ungraded", titleRead: { condition: "unknown", confidence: 0 } }),
        { condition: "unknown", rung: "none", chances: null, checked: null, seen: [], defects: [], conflicts: [] });
});

test("every defect the seller names is kept beside the condition, with its source and words", () => {
    const answer = conditionFromEvidence({ title: `${TITLE} NM small crease`, notes: ["Light scratches and edge wear", "Heavy scratches on the holo"], field: "Near mint or better" });
    assert.equal(answer.condition, "NM");
    assert.deepEqual(answer.defects, [{ defect: "crease", words: "small crease", source: "title" }, { defect: "scratches", words: "Light scratches", source: "notes" },
        { defect: "edge wear", words: "edge wear", source: "notes" }]);
    // Writing or a missing piece marks a card without naming its condition.
    for (const note of ["Name written on the back", "Corner missing"]) {
        const marked = conditionFromEvidence({ title: TITLE, notes: [note] });
        assert.deepEqual([marked.rung, marked.condition, marked.seen[0]?.signal], ["defects", "unknown", "defects:marked"], note);
    }
});
