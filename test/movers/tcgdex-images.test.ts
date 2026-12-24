import { test } from "node:test";
import assert from "node:assert/strict";
import { resolveMoverImages, type ImageCache, type ImageCacheDocument } from "../../server/movers/images.ts";
import { localIds, nameWords, setCandidates, tcgdexImageLookup } from "../../server/movers/tcgdex-images.ts";
import { fossilLaprasUnlimitedPhoto, printingPhoto } from "../../shared/catalog-photo.ts";
import { PHOTO_CHECK } from "../../server/search/catalog/catalog-photo-edition.ts";
import { emptyLists, type MoverRow, type MoversSnapshot } from "../../shared/movers/types.ts";

// No provider calls: TCGdex, PKMNPrices and the edition check are stubs.
const SETS = [{ id: "base2", name: "Jungle" }, { id: "base3", name: "Fossil" }, { id: "swsh12.5gg", name: "Crown Zenith Galarian Gallery" }, { id: "swsh12.5", name: "Crown Zenith" },
    { id: "sv03.5", name: "151" }, { id: "sv01", name: "Scarlet & Violet" }, { id: "swsh11tg", name: "Lost Origin Trainer Gallery" }, { id: "swsh11", name: "Lost Origin" },
    { id: "mep", name: "MEP Black Star Promos" }, { id: "me01", name: "Mega Evolution" }, { id: "ecard1", name: "Expedition Base Set" }, { id: "30th-c", name: "30th Classic Collection" }, { id: "30th", name: "30th Celebration" }];
const stock = (n: number) => `https://images.pkmnprices.com/cards/${String(n).padStart(16, "0")}.webp`;
const dex = (path: string) => `https://assets.tcgdex.net/en/${path}/high.webp`;
const row = (id: string, over: Partial<MoverRow> = {}): MoverRow => ({ tcgplayerId: id, name: "Card", set: "Set", number: "1/2", printing: "Holofoil", price: 40, previousPrice: 30,
    changePct: 33, changeUsd: 10, sales7d: 5, sales30d: 10, ...over });
const snap = (rows: MoverRow[]): MoversSnapshot => ({ version: 1, generatedAt: "2026-12-21T13:00:00.000Z", source: "justtcg", lists: { ...emptyLists(), "7d-up": rows }, requestsUsed: 80 });
function memory(document: ImageCacheDocument = { version: 1, entries: {} }) {
    const cache: ImageCache = { async load() { return structuredClone(document); }, async save(next) { document = structuredClone(next); } };
    return { cache, current: () => document };
}
const now = () => new Date("2026-12-21T14:00:00.000Z");
const pictures = (s: MoversSnapshot) => s.lists["7d-up"].map(r => r.imageUrl ?? null);

test("TCGdex sets and numbers are matched from JustTCG's names", () => {
    assert.deepEqual(setCandidates("SWSH: Crown Zenith: Galarian Gallery", SETS).map(s => s.id)[0], "swsh12.5gg");
    assert.deepEqual(setCandidates("SV: Scarlet & Violet 151", SETS).map(s => s.id)[0], "sv03.5");
    assert.deepEqual(setCandidates("SV01: Scarlet & Violet Base Set", SETS).map(s => s.id)[0], "sv01");
    assert.deepEqual(setCandidates("SWSH11: Lost Origin Trainer Gallery", SETS).map(s => s.id)[0], "swsh11tg");
    assert.deepEqual(setCandidates("Jungle", SETS).map(s => s.id), ["base2"]);
    assert.equal(setCandidates("ME: Mega Evolution Promo", SETS)[0]?.id, "mep");
    assert.equal(setCandidates("ME01: Mega Evolution", SETS)[0]?.id, "me01");
    assert.equal(setCandidates("Expedition", SETS)[0]?.id, "ecard1");
    assert.equal(setCandidates("ME: 30th Celebration Classic Collection", SETS)[0]?.id, "30th-c");
    assert.deepEqual(localIds("056/094"), ["056", "56"]);
    assert.deepEqual(localIds("TG10/TG30"), ["TG10"]);
    assert.deepEqual(localIds("10/62"), ["10"]);
    assert.equal(nameWords("Charizard V (Full Art)"), "charizard v");
    assert.equal(nameWords("Kommo-o [Staff]"), "kommo o");
});

test("the TCGdex lookup asks for the set list once, then the card, and checks the name", async () => {
    const asked: string[] = [];
    const lookup = tcgdexImageLookup(async url => {
        asked.push(url);
        if (url.endsWith("/sets")) return SETS;
        if (url.endsWith("/sets/base2/12")) return { name: "Vaporeon", image: "https://assets.tcgdex.net/en/base/base2/12" };
        if (url.endsWith("/sets/base3/10")) return { name: "Hitmonlee", image: "https://assets.tcgdex.net/en/base/base3/10" };
        return null;
    });
    assert.equal(await lookup(row("1", { name: "Vaporeon", set: "Jungle", number: "12/64" })), dex("base/base2/12"));
    assert.equal(await lookup(row("2", { name: "Lapras (10)", set: "Fossil", number: "10/62" })), null, "a different card at that number is not used");
    assert.equal(asked.filter(url => url.endsWith("/sets")).length, 1);
    assert.equal(lookup.calls(), 3);
});

test("PKMNPrices and TCGdex are asked at the same time; TCGdex fills a card PKMNPrices has no picture for", async () => {
    const order: string[] = [];
    let releasePrimary!: () => void;
    const primaryGate = new Promise<void>(resolve => { releasePrimary = resolve; });
    // PKMNPrices answers only once all four calls have started.
    const started = (name: string) => { order.push(name); if (order.length === 4) releasePrimary(); };
    const lookup = async (id: string) => { started("pkmn:" + id); await primaryGate; return id === "1" ? stock(1) : null; };
    const backup = async (r: MoverRow) => { started("dex:" + r.tcgplayerId); return dex(`sv/sv03.5/${r.tcgplayerId}`); };
    const m = memory();
    const result = await resolveMoverImages(snap([row("1"), row("2")]), { cache: m.cache, lookup, backup, now, concurrency: 2 });
    // Both sources were started before PKMNPrices answered anything.
    assert.deepEqual(order.slice(0, 4).sort(), ["dex:1", "dex:2", "pkmn:1", "pkmn:2"]);
    assert.deepEqual(pictures(result.snapshot), [stock(1), dex("sv/sv03.5/2")]);
    assert.equal(result.counts.backupLooked, 2);
    assert.equal(m.current().entries["2"]!.backup!.url, dex("sv/sv03.5/2"));
});

test("on two-edition WOTC cards a picture shows only on its own edition's row; a reviewed scan wins", async () => {
    const rows = [
        row("10", { name: "Wigglytuff", set: "Jungle", number: "16/64", printing: "Unlimited Holofoil" }),
        row("11", { name: "Snorlax", set: "Jungle", number: "11/64", printing: "1st Edition Holofoil" }),
        row("12", { name: "Lapras (10)", set: "Fossil", number: "10/62", printing: "Unlimited Holofoil" }),
    ];
    // PKMNPrices already answered with 1st Edition photos (cached); TCGdex is asked for the rows still blank.
    const m = memory({ version: 1, entries: {
        "10": { url: stock(10), checkedAt: now().toISOString(), edition: "first-edition" },
        "11": { url: stock(11), checkedAt: now().toISOString(), edition: "unlimited", editionCheck: PHOTO_CHECK },
        "12": { url: stock(12), checkedAt: now().toISOString(), edition: "first-edition" },
    } });
    const asked: string[] = [];
    const backup = async (r: MoverRow) => { asked.push(r.tcgplayerId); return dex(`base/x/${r.tcgplayerId}`); };
    const label = async (url: string) => url.endsWith("/10/high.webp") ? "unlimited" as const : "unlimited" as const;
    const result = await resolveMoverImages(snap(rows), { cache: m.cache, lookup: async () => { throw new Error("cached"); }, backup, label, log: async () => {}, now });
    assert.deepEqual(asked.sort(), ["10", "11"], "the reviewed Lapras scan needs no backup");
    assert.deepEqual(pictures(result.snapshot), [dex("base/x/10"), null, fossilLaprasUnlimitedPhoto],
        "TCGdex's Unlimited scan fills Unlimited Wigglytuff; 1st Edition Snorlax keeps its placeholder (no confirmed 1st Edition photo)");
    // Next run: nothing asked again.
    const again = await resolveMoverImages(snap(rows), { cache: m.cache, lookup: async () => { throw new Error("cached"); },
        backup: async () => { throw new Error("cached"); }, label: async () => { throw new Error("checked once"); }, log: async () => {}, now });
    assert.deepEqual(pictures(again.snapshot), pictures(result.snapshot));
});

test("a failed edition check (no spending lease yet) makes the scheduler try the fill again soon", async () => {
    const rows = [row("20", { name: "Wigglytuff", set: "Jungle", number: "16/64", printing: "Unlimited Holofoil" })];
    let saved: MoversSnapshot | null = snap(rows);
    const store = { async load() { return saved; }, async save(next: MoversSnapshot) { saved = next; } };
    let refuse = true;
    const { startMoversSchedule } = await import("../../server/movers/schedule.ts");
    const schedule = startMoversSchedule({ env: { MOVERS_ENABLED: "true" }, store, now: () => new Date("2026-12-21T20:00:00Z"), checkEveryMs: 3_600_000, retryMs: 20,
        run: async () => { throw new Error("no scan expected"); },
        images: { cache: memory().cache, lookup: async () => stock(20), label: async () => { if (refuse) throw new Error("no lease"); return "unlimited"; } },
        log: { info() {}, warn() {} } });
    await schedule.check();
    assert.equal(saved!.lists["7d-up"][0]!.imageUrl, undefined);
    refuse = false;
    for (let i = 0; i < 50 && !saved!.lists["7d-up"][0]!.imageUrl; i++) await new Promise(resolve => setTimeout(resolve, 10));
    assert.equal(saved!.lists["7d-up"][0]!.imageUrl, stock(20));
    schedule.stop();
});

test("a picture an older check called Unlimited is checked again, and hidden until it is", async () => {
    const rows = [row("20", { name: "Magneton (11)", set: "Fossil", number: "11/62", printing: "Unlimited Holofoil", imageUrl: stock(20) }),
        row("21", { name: "Moltres (12)", set: "Fossil", number: "12/62", printing: "1st Edition Holofoil" })];
    const old = { checkedAt: now().toISOString() };
    const m = memory({ version: 1, entries: { "20": { ...old, url: stock(20), edition: "unlimited", backup: { ...old, url: dex("base/base3/11"), edition: "unlimited" } },
        "21": { ...old, url: stock(21), edition: "first-edition" } } });
    const run = (label: (url: string) => Promise<"first-edition" | "unlimited">) => resolveMoverImages(snap(rows), { cache: m.cache,
        lookup: async () => { throw new Error("cached"); }, backup: async () => { throw new Error("cached"); }, label, log: async () => {}, now });
    const failed = await run(async () => { throw new Error("offline"); });
    assert.deepEqual(pictures(failed.snapshot), [null, stock(21)], "a blank until the check works; the stamp it saw still counts");
    const asked: string[] = [];
    const fixed = await run(async url => { asked.push(url); return "first-edition"; });
    assert.deepEqual(asked, [stock(20), dex("base/base3/11")]);
    assert.deepEqual(pictures(fixed.snapshot), [null, stock(21)]);
    await run(async () => { throw new Error("checked once"); });
    assert.equal(m.current().entries["20"]!.edition, "first-edition");
});

test("the early-set Unlimited cards Movers lists have an inspected picture, whatever the punctuation", async () => {
    const rows = [["Jolteon (4)", "Jungle", "04/64"], ["Gengar (20)", "Fossil", "20/62"], ["Light Jolteon", "Neo Destiny", "48/105"], ["Lt. Surge's Jolteon", "Gym Challenge", "028/132"],
        ["Umbreon (32)", "Neo Discovery", "32/75"], ["Misty's Seadra", "Gym Heroes", "009/132"],
        ["Dark Charizard (4)", "Team Rocket", "04/82"], ["Blaine's Charizard", "Gym Challenge", "002/132"], ["Espeon (1)", "Neo Discovery", "01/75"], ["Shining Gyarados", "Neo Revelation", "65/64"],
        ["Rocket's Mewtwo", "Gym Challenge", "014/132"], ["Ampharos (1)", "Neo Genesis", "01/111"], ["Lt. Surge's Electabuzz (6)", "Gym Heroes", "006/132"]]
        .flatMap(([name, set, number], i) => ["Unlimited", "1st Edition"].map(printing => row(String(30 + i), { name, set, number, printing })));
    const m = memory({ version: 1, entries: Object.fromEntries(rows.map(r => [r.tcgplayerId, { url: null, checkedAt: now().toISOString(), backup: { url: null, checkedAt: now().toISOString() } }])) });
    const result = await resolveMoverImages(snap(rows), { cache: m.cache, lookup: async () => { throw new Error("cached"); }, backup: async () => { throw new Error("cached"); },
        label: async () => { throw new Error("inspected"); }, log: async () => {}, now });
    const shown = pictures(result.snapshot);
    assert.ok(shown.every((url, i) => url?.startsWith(i % 2 ? "https://assets.tcgdex.net/en/" : "https://storage.googleapis.com/images.pricecharting.com/")), String(shown));
    assert.equal(shown[7], "https://assets.tcgdex.net/en/gym/gym2/28/high.webp");
    // Holo Gengar 5/62 is another card with its own picture.
    assert.ok(![shown[2], null].includes(printingPhoto({ name: "Gengar", set: "Fossil", number: "5/62" }, "unlimited")));
});

test("a card TCGdex has no picture of gets its backup scan, and the saved copy is kept", async () => {
    const scan = "https://images.pokemontcg.io/sm35/1_hires.png", checkedAt = now().toISOString();
    const bulbasaur = tcgdexImageLookup(async url => url.endsWith("/sets") ? [{ id: "sm3.5", name: "Shining Legends" }] : { id: "sm3.5-1", name: "Bulbasaur" });
    // A miss this lookup made stands for a week; one an older lookup made is asked again.
    const store = memory({ version: 1, entries: { 9: { url: null, checkedAt, backup: { url: null, checkedAt } } } });
    const { snapshot } = await resolveMoverImages(snap([row("9", { name: "Bulbasaur", set: "Shining Legends", number: "1/73" })]), { cache: store.cache, lookup: async () => null, backup: bulbasaur, now });
    assert.deepEqual(pictures(snapshot), [scan]);
    assert.equal((await store.cache.load()).entries["9"]?.backup?.url, scan);
});

test("a 30th Celebration reprint is found by its printed number, and a lettered Mew by its letter", async () => {
    // TCGdex lists an address for this Mew that has no file behind it.
    const asked: string[] = [], mew = "https://images.scrydex.com/pokemon/me55-R/large";
    const lookup = tcgdexImageLookup(async url => { asked.push(url); return url.endsWith("/sets") ? SETS : { id: "30th-R", name: "Mew", image: "https://assets.tcgdex.net/en/me/30th/R" }; });
    assert.equal(await lookup(row("1", { name: "Lugia", set: "ME: 30th Celebration Classic Collection", number: "149/147" })), "https://images.scrydex.com/pokemon/me55c-149/large");
    assert.deepEqual(asked, []);
    assert.equal(await lookup(row("2", { name: "Mew", set: "ME: 30th Celebration", number: "R/RGB" })), mew);
    assert.deepEqual(asked.slice(1).map(url => url.split("/sets/")[1]), ["30th/R"]);
    // A dead address saved before is replaced without asking again.
    const checkedAt = now().toISOString(), store = memory({ version: 1, entries: { 717607: { url: null, checkedAt, backup: { url: dex("me/30th/R"), checkedAt } } } });
    const saved = await resolveMoverImages(snap([row("717607", { name: "Mew", set: "ME: 30th Celebration", number: "R/RGB" })]), { cache: store.cache, lookup: async () => { throw new Error("cached"); }, backup: async () => { throw new Error("cached"); }, now });
    assert.deepEqual(pictures(saved.snapshot), [mew]);
});
