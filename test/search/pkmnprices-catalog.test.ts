import assert from "node:assert/strict";
import test from "node:test";
import { scanForValue } from "../../server/value/scan.ts";
import { printingOptions } from "../../server/value/service.ts";
import { namesCatalogCard, pkmnCatalogImage, resolvePkmnPricesCatalog } from "../../server/search/catalog/pkmnprices-catalog.ts";
import { askDayObservation, summarizeAsks, type AskSummary } from "../../server/value/ask-day.ts";
import { pricedPrinting } from "../../server/search/catalog/priced-printing.ts";
import { parseCardSearch } from "../../server/search/card-search.ts";
import { getProviderContext, withProviderContext } from "../../server/lib/provider-context.ts";
import { getPriceResearchSignal } from "../../server/pricing/research-budget.ts";

const card = (extra: Record<string, unknown> = {}) => ({ id: 10, name: "Mewtwo", number: "10", total_set_number: "102",
    image_url: "https://images.pkmnprices.com/cards/10.jpg", rarity: "Rare Holo", set: { id: 1, name: "Base Set" }, ...extra });
const set = { id: 1, name: "Base Set", language: "English", card_count: 102 };
const page = (rows: unknown[], extra: Record<string, unknown> = {}) => ({ data: rows,
    pagination: { page: 1, per_page: 8, total: rows.length, total_pages: 1, next_cursor: null, ...extra } });
const query = { name: "mewtwo", number: "010/102", set: "Base Set", finish: "holo" } as const;
function fixture(options: { briefs?: unknown[]; detail?: unknown; set?: unknown; pagination?: Record<string, unknown>; onGet?: () => void } = {}) {
    const calls: URL[] = [];
    return { calls, get: async (path: string) => {
        options.onGet?.();
        const url = new URL(path, "https://api.pkmnprices.com/v1"); calls.push(url);
        if (url.pathname === "/cards") return page(options.briefs ?? [card()], options.pagination);
        if (url.pathname === "/sets") return page([options.set ?? set]);
        if (url.pathname === "/sets/1") return options.set ?? set;
        if (url.pathname === "/cards/10") return options.detail ?? { ...card(), prices: [{ variant: "Holofoil", market_price: 12 }] };
        throw Error(`Unexpected fixture request ${url.pathname}`);
    } };
}
// Synthetic catalog rows only. No claim that a particular card is currently priced.
const team = "Charizard & Braixen GX";
const eclipse = (name = "Cosmic Eclipse") => card({ name: team + " (Secret)", number: "251", total_set_number: "236", set: { id: 1, name } });
const tagQuery = { name: team, number: "251/236", set: "Cosmic Eclipse" };

test("Cosmic Eclipse is an expansion, including its exact catalog aliases", async () => {
    for (const name of ["Cosmic Eclipse", "SM12: Cosmic Eclipse", "Sun & Moon: Cosmic Eclipse"]) {
        const row = eclipse(name);
        const f = fixture({ briefs: [row], set: { ...set, name }, detail: { ...row, prices: [{ variant: "Holofoil" }] } });
        const result = await resolvePkmnPricesCatalog(tagQuery, undefined, f);
        assert.equal(result?.status, "matched", name);
        assert.equal(result?.candidates[0]?.number, "251/236");
        assert.deepEqual(f.calls.map(url => url.pathname), ["/cards", "/sets/1", "/cards/10"]);
        assert.equal(f.calls[0]!.searchParams.get("name"), team);
        assert.equal(f.calls[0]!.searchParams.get("total_set_number"), "236");
    }
});

test("Cosmic Eclipse never exempts a special card, a qualified set or the SM230 promo", async () => {
    for (const row of [eclipse("Cosmic Eclipse (Cosmic Holo)"), eclipse("SM11: Cosmic Eclipse"), eclipse("Cosmic Eclipse Stamped"),
        { ...eclipse(), pattern: "Cosmic Holo" }, { ...eclipse(), stamp: "League" },
        { ...eclipse(), name: team + " Cosmic Holo" }, { ...eclipse(), name: team + " Cosmos Holo" },
        { ...eclipse(), name: team, number: "SM230", total_set_number: null, set: { id: 1, name: "SM Promos" } }]) {
        const f = fixture({ briefs: [row] });
        const result = await resolvePkmnPricesCatalog({ name: row.name, number: tagQuery.number }, undefined, f);
        assert.deepEqual(result?.candidates, []);
        assert.equal(f.calls.length, 1, "reject before detail reads");
    }
    const row = eclipse();
    const f = fixture({ briefs: [row], set: { ...set, name: tagQuery.set }, detail: { ...row, pattern: "Cosmic Holo" } });
    await assert.rejects(resolvePkmnPricesCatalog(tagQuery, undefined, f), /conflicting card details/);
});

test("Cosmic Eclipse scan preserves unique, ambiguous and missing printings without rereading the photo", async () => {
    for (const count of [1, 2, 0]) {
        let reads = 0, lookups = 0;
        const calls: string[] = [];
        const rows = Array.from({ length: count }, (_, i) => ({ ...eclipse(), id: 10 + i, prices: [{ variant: "Holofoil" }] }));
        const get = async (path: string) => {
            const url = new URL(path, "https://fixture.invalid");
            calls.push(url.pathname);
            if (url.pathname === "/cards") return page(rows);
            if (url.pathname === "/sets/1") return { ...set, name: tagQuery.set };
            const row = rows.find(item => url.pathname === "/cards/" + item.id);
            if (!row) throw Error(path);
            return row;
        };
        const result = await scanForValue("data:image/jpeg;base64,AAAA", undefined, {
            read: async () => {
                reads++;
                return { ...tagQuery, firstEdition: false, shadowless: null, slab: null, finish: "holo", condition: null };
            },
            printings: async (query, signal) => {
                lookups++;
                return printingOptions(query, signal, (q, s) => resolvePkmnPricesCatalog(q, s, { get }),
                    async () => { throw Error("unexpected year query"); }, get);
            },
        });
        assert.equal(reads, 1);
        assert.equal(lookups, count ? 1 : 2);
        assert.deepEqual(result.options.map(o => [o.catalogId, o.set, o.number, o.finish]),
            rows.map(row => ["pkmnprices-" + row.id, tagQuery.set, "251/236", "holo"]));
        assert.equal(result.otherSet, undefined);
        // No new requests. A miss retains the existing set, no-set, missing-total and scan fallback reads.
        assert.equal(calls.filter(path => path === "/cards").length, count ? 1 : 4);
        assert.equal(calls.length, count ? 2 + 2 * count : 4);
    }
});


test("PKMNPrices resolves exact identity and artwork through one accounted scope without inventing a year", async () => {
    const controller = new AbortController();
    const scopes = new Set<string>();
    const f = fixture({ onGet: () => {
        assert.equal(getPriceResearchSignal(), controller.signal);
        assert.match(getProviderContext().searchId!, /^[a-f0-9-]{36}$/);
        scopes.add(getProviderContext().searchId!);
    } });
    const result = await resolvePkmnPricesCatalog(query, controller.signal, f);
    assert.deepEqual(result, { status: "matched", truncated: false, candidates: [{ catalogId: "pkmnprices-10", provider: "PKMNPrices", name: "Mewtwo",
        set: "Base Set", number: "10/102", year: null, finishes: ["holo"], image: "https://images.pkmnprices.com/cards/10.jpg",
        sourceUrl: "https://api.pkmnprices.com/v1/cards/10" }] });
    assert.equal(scopes.size, 1);
    assert.equal(f.calls.length, 3);
    assert.equal(f.calls[0]!.searchParams.get("number"), "10");
    assert.equal(f.calls[0]!.searchParams.get("total_set_number"), "102");
    assert.equal(f.calls[0]!.searchParams.get("language"), "English");
    assert.equal(f.calls[0]!.searchParams.get("per_page"), "24", "a popular number has more reprints than one short page");
    assert.equal(f.calls[2]!.searchParams.get("currency"), "usd");
});

test("an inherited search scope is preserved for catalog accounting", async () => {
    const searchId = "11111111-1111-4111-8111-111111111111";
    const f = fixture({ onGet: () => assert.equal(getProviderContext().searchId, searchId) });
    await withProviderContext({ searchId }, () => resolvePkmnPricesCatalog(query, undefined, f));
});

test("year-only queries use a year-capable catalog before any paid broad-name work", async () => {
    const f = fixture();
    assert.equal(await resolvePkmnPricesCatalog({ name: "Mewtwo", year: 1999 }, undefined, f), null);
    assert.equal(f.calls.length, 0);
    assert.equal((await resolvePkmnPricesCatalog({ ...query, year: 1999 }, undefined, f))?.candidates[0]?.year, null);
});

test("wrong denominators, owner forms, reprints and missing fractions cannot pass as exact cards", async () => {
    for (const incorrect of [card({ total_set_number: "130" }), card({ total_set_number: null }), card({ name: "Rocket's Mewtwo" }),
        card({ stamp: "30th Anniversary" }), card({ set: { id: 1, name: "Celebrations" } })]) {
        const f = fixture({ briefs: [incorrect] });
        assert.equal((await resolvePkmnPricesCatalog(query, undefined, f))?.status, "not-found");
        assert.equal(f.calls.length, 1);
    }
});

test("a named Celebrations release is an available catalog identity rather than a blanket exclusion", async () => {
    const celebrationSet = { ...set, name: "Celebrations: Classic Collection" };
    const celebrationCard = card({ name: "Shining Magikarp", number: "66", total_set_number: "64", set: celebrationSet });
    const f = fixture({ briefs: [celebrationCard], detail: { ...celebrationCard, prices: [{ variant: "Holofoil" }] }, set: celebrationSet });
    const result = await resolvePkmnPricesCatalog({ name: "Shining Magikarp", number: "66/64", set: "Celebrations", finish: "holo" }, undefined, f);
    assert.equal(result?.status, "matched");
    assert.equal(result?.candidates[0]?.set, "Celebrations: Classic Collection");
    assert.equal(result?.candidates[0]?.number, "66/64");
});

test("the catalog verifies the set language and does not trust ignored search filters", async () => {
    const f = fixture({ set: { ...set, language: "Japanese" } });
    assert.equal((await resolvePkmnPricesCatalog(query, undefined, f))?.status, "not-found");
    assert.equal(f.calls.length, 2);
});

test("finish comes from explicit detail variants, never rarity or edition labels", async () => {
    const missing = fixture({ detail: { ...card(), prices: [{ variant: "Unlimited" }, { variant: "1st Edition" }] } });
    assert.deepEqual((await resolvePkmnPricesCatalog(query, undefined, missing))?.candidates[0]?.finishes, []);
    const different = fixture({ detail: { ...card(), prices: [{ variant: "Normal" }, { variant: "Reverse Holofoil" }] } });
    assert.equal((await resolvePkmnPricesCatalog(query, undefined, different))?.status, "not-found");
    const any = fixture({ detail: { ...card(), prices: [{ variant: "Normal" }, { variant: "Reverse Holofoil" }, { variant: "Holofoil" }] } });
    assert.deepEqual((await resolvePkmnPricesCatalog({ ...query, finish: "any" }, undefined, any))?.candidates[0]?.finishes, ["non-holo", "reverse-holo", "holo"]);
    const combined = fixture({ detail: { ...card(), prices: [{ variant: "1st Edition Holofoil" }, { variant: "Unlimited Holofoil" }] } });
    assert.deepEqual((await resolvePkmnPricesCatalog(query, undefined, combined))?.candidates[0]?.finishes, ["holo"]);
});

test("equivalent leading-zero fractions agree, while conflicting detail identity fails closed", async () => {
    const normalized = fixture({ detail: { ...card({ number: "010", total_set_number: "010/102" }), prices: [{ variant: "Holofoil" }] } });
    assert.equal((await resolvePkmnPricesCatalog(query, undefined, normalized))?.status, "matched");
    for (const altered of [{ number: "11" }, { total_set_number: "130" }, { stamp: "Anniversary" }]) {
        const f = fixture({ detail: { ...card(altered), prices: [{ variant: "Holofoil" }] } });
        await assert.rejects(resolvePkmnPricesCatalog(query, undefined, f), /conflicting card details/);
    }
});

test("set-only queries narrow by set ID and avoid redundant set detail requests", async () => {
    const f = fixture();
    const result = await resolvePkmnPricesCatalog({ name: "Mewtwo", set: "Base Set", finish: "holo" }, undefined, f);
    assert.equal(result?.status, "matched");
    assert.deepEqual(f.calls.map(url => url.pathname), ["/sets", "/cards", "/cards/10"]);
    assert.equal(f.calls[0]!.searchParams.get("name"), "base set");
    assert.equal(f.calls[1]!.searchParams.get("set_id"), "1");
});

test("a verified collector-number suffix preserves both Aquapolis Ampharos printings", async () => {
    const aquapolis = { id: 491, name: "Aquapolis", language: "English", card_count: 186 };
    const holo = card({ id: 15612, name: "Ampharos (H1)", number: "H01", total_set_number: "H32", set: aquapolis });
    const regular = card({ id: 15629, name: "Ampharos", number: "001", total_set_number: "147", set: aquapolis });
    const paths: string[] = [];
    const result = await resolvePkmnPricesCatalog({ name: "Ampharos", set: "Aquapolis", finish: "any" }, undefined, { get: async path => {
        paths.push(path);
        const url = new URL(path, "https://api.pkmnprices.com");
        if (url.pathname === "/sets") return page([aquapolis]);
        if (url.pathname === "/cards") return page([holo, regular]);
        if (url.pathname === "/cards/15612") return { ...holo, prices: [{ variant: "Holofoil" }] };
        if (url.pathname === "/cards/15629") return { ...regular, prices: [{ variant: "Normal" }, { variant: "Reverse Holofoil" }] };
        throw Error("Unexpected catalog request");
    } });
    assert.equal(result?.status, "ambiguous"); assert.equal(result?.truncated, false);
    assert.deepEqual(result?.candidates.map(c => ({ name: c.name, number: c.number, finishes: c.finishes })), [
        { name: "Ampharos", number: "H01/H32", finishes: ["holo"] },
        { name: "Ampharos", number: "001/147", finishes: ["non-holo", "reverse-holo"] },
    ]);
    assert.equal(paths.length, 4);
});

test("collector suffix normalization cannot erase wrong numbers, owners or printed forms", async () => {
    for (const name of ["Mewtwo (11)", "Mewtwo (10/130)", "Rocket's Mewtwo (10)", "Mewtwo EX (10)", "Mewtwo (Unknown)"]) {
        const f = fixture({ briefs: [card({ name })] });
        assert.equal((await resolvePkmnPricesCatalog(query, undefined, f))?.status, "not-found", name);
        assert.equal(f.calls.length, 1);
    }
    const good = fixture({ briefs: [card({ name: "Mewtwo (10/102)" })], detail: { ...card({ name: "Mewtwo (010)" }), prices: [{ variant: "Holofoil" }] } });
    assert.equal((await resolvePkmnPricesCatalog(query, undefined, good))?.candidates[0]?.name, "Mewtwo");
});

test("partial provider pages stay ambiguous and never trigger pagination or duplicate detail calls", async () => {
    const f = fixture({ briefs: [card(), card()], pagination: { total: 100, total_pages: 13, next_cursor: "next" } });
    const result = await resolvePkmnPricesCatalog(query, undefined, f);
    assert.equal(result?.status, "ambiguous"); assert.equal(result?.truncated, true);
    assert.equal(result?.candidates.length, 1); assert.equal(f.calls.length, 3);
    const oversized = fixture({ briefs: Array.from({ length: 25 }, () => card()) });
    await assert.rejects(resolvePkmnPricesCatalog(query, undefined, oversized), /invalid pagination/);
    assert.equal(oversized.calls.length, 1);
});

test("cancellation after an accepted response prevents any further provider work", async () => {
    const controller = new AbortController();
    let calls = 0;
    await assert.rejects(resolvePkmnPricesCatalog(query, controller.signal, { get: async () => {
        calls++; controller.abort(); return page([card()]);
    } }), { name: "AbortError" });
    assert.equal(calls, 1);
});

test("reference artwork is limited to the documented image CDN", () => {
    assert.equal(pkmnCatalogImage("https://images.pkmnprices.com/cards/10.jpg"), "https://images.pkmnprices.com/cards/10.jpg");
    assert.equal(pkmnCatalogImage("https://images.pkmnprices.com/cards/800fb58f375d90e8.webp"), "https://images.pkmnprices.com/cards/800fb58f375d90e8.webp");
    // Newer cards, such as the 30th Celebration, have 20 characters.
    assert.equal(pkmnCatalogImage("https://images.pkmnprices.com/cards/0123456789abcdef0123.webp"), "https://images.pkmnprices.com/cards/0123456789abcdef0123.webp");
    for (const name of ["0123456789abcdef012", "0123456789abcdef01234", "0123456789abcdefghij"]) assert.equal(pkmnCatalogImage(`https://images.pkmnprices.com/cards/${name}.webp`), undefined);
    for (const url of ["https://evil.test/cards/10.jpg", "https://images.pkmnprices.com.evil.test/cards/10.jpg", "http://images.pkmnprices.com/cards/10.jpg",
        "https://images.pkmnprices.com:8443/cards/10.jpg", "https://user:pass@images.pkmnprices.com/cards/10.jpg", "https://images.pkmnprices.com/cards/10.jpg?secret=x",
        "https://images.pkmnprices.com/cards/10.jpg#hash", "https://images.pkmnprices.com/cards/%2F10.jpg"]) assert.equal(pkmnCatalogImage(url), undefined);
});

test("explicit editions exclude conflicting catalog printings before detail work", async () => {
    const shadowless = { id: 1, name: "Base Set (Shadowless)" };
    const excluded = fixture({ briefs: [card({ set: shadowless })] });
    assert.equal((await resolvePkmnPricesCatalog({ ...query, edition: "unlimited" }, undefined, excluded))?.status, "not-found");
    assert.equal(excluded.calls.length, 1);
    const allowed = fixture({ briefs: [card({ set: shadowless })], set: { ...set, ...shadowless },
        detail: { ...card({ set: shadowless }), prices: [{ variant: "Unlimited Holofoil" }] } });
    assert.equal((await resolvePkmnPricesCatalog({ ...query, edition: "shadowless" }, undefined, allowed))?.candidates[0]?.edition, "shadowless");
});


test("a holo search by name alone asks for holo rares first and falls back to the plain name", async () => {
    // The catalog lists a name in id order and only one page fits; holo rares hold the classic printings.
    const holo = fixture();
    await resolvePkmnPricesCatalog({ name: "mewtwo", finish: "holo" }, undefined, holo);
    assert.equal(holo.calls[0]!.searchParams.get("rarity"), "Holo Rare");
    assert.equal(holo.calls.filter(url => url.pathname === "/cards").length, 1);
    const calls: URL[] = [];
    const empty = { get: async (path: string) => {
        const url = new URL(path, "https://api.pkmnprices.com/v1"); calls.push(url);
        if (url.pathname === "/cards") return page(url.searchParams.has("rarity") ? [] : [card()]);
        return fixture().get(path);
    } };
    const found = await resolvePkmnPricesCatalog({ name: "mewtwo", finish: "holo" }, undefined, empty);
    assert.deepEqual(calls.filter(url => url.pathname === "/cards").map(url => url.searchParams.get("rarity")), ["Holo Rare", null]);
    assert.equal(found?.candidates[0]?.catalogId, "pkmnprices-10");
    // A set or number already narrows the lookup, and other finishes never filter by rarity.
    for (const narrowed of [query, { name: "mewtwo", finish: "non-holo" }] as const) {
        const f = fixture();
        await resolvePkmnPricesCatalog(narrowed, undefined, f);
        assert.equal(f.calls[0]!.searchParams.get("rarity"), null);
    }
});

test("a set filed under another name is still found when no number is typed", async () => {
    for (const [typed, filed] of [["EX Dragon", "Dragon"], ["Dragon", "Dragon"], ["Sun & Moon", "SM Base Set"], ["SM Base Set", "SM Base Set"], ["WoTC Promo", "WoTC Promo"], ["Wizards Black Star Promos", "WoTC Promo"],
        ["Evolutions", "XY - Evolutions"], ["SWSH08: Fusion Strike", "SWSH08: Fusion Strike"]] as const) {
        const set = { id: 1, name: filed, language: "English", card_count: 97 }, listed = card({ set });
        // The catalog matches a set's name literally.
        const result = await resolvePkmnPricesCatalog({ name: listed.name, set: typed, finish: "any" }, undefined, { get: async path => {
            const url = new URL(path, "https://api.pkmnprices.com");
            if (url.pathname === "/sets") return page(filed.toLowerCase().includes(url.searchParams.get("name")!) ? [set] : []);
            return url.pathname === "/cards" ? page([listed]) : { ...listed, prices: [{ variant: "Holofoil" }] };
        } });
        assert.equal(result?.candidates.length, 1, typed);
    }
});

test("catalog-bound edition-only commons save distinct daily asks even when there are no sales", async () => {
    const asOf = "2026-12-23T12:05:00Z", saved: AskSummary[] = [];
    const cases = [
        ["Abra", "Base Set (Shadowless)", 43, 102, "shadowless", "Unlimited"],
        ["Oddish", "Jungle", 58, 64, "unlimited", "Unlimited"],
        ["Ekans", "Fossil", 46, 62, "first-edition", "1st Edition"],
    ] as const;
    for (const [name, setName, local, total, edition, variant] of cases) {
        const set = { id: 1, name: setName, language: "English", card_count: total };
        const brief = card({ name, number: String(local), total_set_number: String(total), rarity: "Common", set });
        const prices = [{ variant: "Unlimited" }, { variant: "1st Edition" }];
        const provider = fixture({ briefs: [brief], detail: { ...brief, prices }, set });
        const criteria = parseCardSearch({ name, set: setName, number: local + "/" + total, edition, finish: "non-holo" });
        const priced = await pricedPrinting(criteria, criteria, undefined, (query, signal) => resolvePkmnPricesCatalog(query, signal, provider));
        assert.equal(priced?.labeled, true, setName);
        const printing = { ...priced!.card, cardId: 10, edition, finish: "non-holo" as const, variant: priced!.variant, image: null };
        assert.equal(printing?.variant, variant, setName);
        const ask = { id: "300000000001", seller: "a", photos: ["front", "back"], band: "NM", printing, price: 2,
            shipping: 1, total: 3, quotedAt: asOf, observedAt: asOf, destination: "local", currency: "USD",
            source: "final-read", format: "fixed", available: true, eligible: true, photoVerified: true, language: "en" };
        const summary = summarizeAsks({ mode: "market", printing, condition: "NM", asOf, destination: "local", asks: [ask] });
        assert.ok(summary, setName);
        saved.push(summary!);
    }
    assert.equal(new Set(saved.map(s => askDayObservation(s).key)).size, cases.length);
    assert.deepEqual(saved.map(s => [s.printing.set, s.printing.edition, s.lowest, s.middle, s.sellers]).sort(),
        cases.map(([,set,,,edition]) => [set, edition, 2, 2, 1]).sort());
});

// The catalog's own rows, matched the way it matches them: a name and a number, as written.
function shelf(cards: { id: number; name: string; number: string; total: string; set: string; labels: string[]; rarity?: string }[]) {
    const names: string[] = [];
    const rows = cards.map(({ id, name, number, total, set, labels, rarity = "Holo Rare" }) => card({ id, name, number, total_set_number: total, rarity,
        set: { id, name: set }, prices: labels.map(variant => ({ variant })) }));
    return { names, get: async (path: string) => {
        const url = new URL(path, "https://api.pkmnprices.com");
        if (url.pathname === "/cards") {
            names.push(url.searchParams.get("name")!);
            return page(rows.filter(row => row.name.toLowerCase().includes(url.searchParams.get("name")!.toLowerCase()) && row.number === url.searchParams.get("number")));
        }
        const found = rows.find(row => url.pathname.endsWith("/" + row.id))!;
        return url.pathname.startsWith("/sets/") ? { ...found.set, language: "English" } : found;
    } };
}
const priceOf = async (request: Record<string, unknown>, cards: Parameters<typeof shelf>[0]) => {
    const criteria = parseCardSearch({ finish: "holo", edition: "unlimited", condition: "any", ...request }), from = shelf(cards);
    const priced = await pricedPrinting(criteria, criteria, undefined, (query, signal) => resolvePkmnPricesCatalog(query, signal, from));
    return priced && [priced.card.catalogId, priced.card.set, priced.variant];
};

test("each Base Set edition is priced from the record that has it", async () => {
    const pikachu = (set: string, id: number, labels: string[]) => ({ id, name: "Pikachu", number: "58", total: "102", set, labels, rarity: "Common" });
    const cards = [pikachu("Base Set", 1, ["Normal"]), pikachu("Base Set (Shadowless)", 2, ["1st Edition", "Unlimited"])];
    const price = (edition: string, from = cards) => priceOf({ name: "Pikachu", number: "58/102", set: "Base Set", finish: "non-holo", edition }, from);
    assert.deepEqual(await price("unlimited"), ["pkmnprices-1", "Base Set", "Normal"]);
    assert.deepEqual(await price("first-edition"), ["pkmnprices-2", "Base Set (Shadowless)", "1st Edition"]);
    assert.deepEqual(await price("shadowless"), ["pkmnprices-2", "Base Set (Shadowless)", "Unlimited"]);
    // A plain record alone never stands in for a 1st Edition.
    assert.equal(await price("first-edition", cards.slice(0, 1)), null);
});

test("a set's short name finds the record filed under its full one", async () => {
    const holo = (id: number, name: string, number: string, total: string, set: string) => ({ id, name, number, total, set, labels: ["Holofoil"] });
    assert.deepEqual(await priceOf({ name: "Mew ex", number: "151/165", set: "151" }, [holo(3, "Mew ex", "151", "165", "SV: Scarlet & Violet 151")]),
        ["pkmnprices-3", "SV: Scarlet & Violet 151", "Holofoil"]);
    for (const set of ["Expedition", "Expedition Base Set"]) assert.deepEqual(await priceOf({ name: "Charizard", number: "6/165", set },
        [holo(4, "Charizard", "6", "165", "Expedition"), holo(5, "Charizard", "6", "165", "Skyridge")]), ["pkmnprices-4", "Expedition", "Holofoil"]);
});

test("an EX or GX left off or hyphenated still finds the one card with that set and number", async () => {
    const cards = [{ id: 6, name: "Charizard EX", number: "12", total: "106", set: "XY - Flashfire", labels: ["Holofoil"] }];
    const flashfire = { number: "12/106", set: "Flashfire" };
    for (const name of ["Charizard EX", "Charizard-EX", "Charizard"]) assert.deepEqual(await priceOf({ name, ...flashfire }, cards), ["pkmnprices-6", "XY - Flashfire", "Holofoil"], name);
    // Another Pokémon, or the bare name in a search that has not checked the photos or number, is still a different card.
    assert.equal(await priceOf({ name: "Mega Charizard", ...flashfire }, cards), null);
    for (const loose of [{ number: "12", formOptional: true }, { number: "12/106" }])
        assert.equal((await resolvePkmnPricesCatalog({ name: "Charizard", set: "Flashfire", ...loose }, undefined, shelf(cards)))?.status, "not-found");
    // A hyphen that belongs to the name stays.
    const porygon = shelf([]);
    await resolvePkmnPricesCatalog({ name: "Porygon-Z", number: "6/100", set: "Stormfront" }, undefined, porygon);
    assert.deepEqual(porygon.names, ["Porygon-Z"]);
});

test("a one-digit lettered number is looked up again the way the catalog writes it", async () => {
    const espeon = card({ name: "Espeon", number: "H09", total_set_number: "H32", set: { id: 1, name: "Aquapolis" } });
    const f = fixture({ detail: { ...espeon, prices: [{ variant: "Holofoil", market_price: 12 }] }, set: { ...set, name: "Aquapolis" } }), asked: (string | null)[] = [];
    const get = async (path: string) => {
        const number = new URL(path, "https://api.pkmnprices.com/v1").searchParams.get("number");
        if (!path.startsWith("/cards?")) return f.get(path);
        asked.push(number);
        return page(number === "H09" ? [espeon] : []);
    };
    const result = await resolvePkmnPricesCatalog({ name: "Espeon", number: "H9/H32", set: "Aquapolis" }, undefined, { get });
    assert.equal(result?.candidates[0]?.number, "H09/H32");
    assert.deepEqual(asked, ["H9", "H09"]);
});

test("a gold star is found without its Delta Species label, and without the Star when its set and full number are typed", () => {
    assert.ok(namesCatalogCard("Charizard Star (Delta Species)", { name: "Charizard Star" }));
    assert.ok(namesCatalogCard("Charizard Star (Delta Species)", { name: "Charizard", number: "100/101", set: "Dragon Frontiers", formOptional: true }));
    assert.ok(namesCatalogCard("Umbreon Star", { name: "Umbreon", number: "17/17", set: "POP Series 5", formOptional: true }));
    assert.ok(!namesCatalogCard("Umbreon Star", { name: "Umbreon", set: "POP Series 5", formOptional: true }));
    assert.ok(!namesCatalogCard("Gardevoir ex (Delta Species)", { name: "Gardevoir ex" }));
});

test("a card only ever printed in foil keeps one finish when a stray plain price is listed", async () => {
    const finishes = async (name: string) => {
        const f = fixture({ briefs: [card({ name })], detail: { ...card({ name }), prices: [{ variant: "Holofoil", market_price: 12 }, { variant: "Normal", market_price: 3 }] } });
        return (await resolvePkmnPricesCatalog({ name, number: "10/102", set: "Base Set" }, undefined, f))?.candidates[0]?.finishes;
    };
    assert.deepEqual(await finishes("Milotic ex"), ["holo"]);
    assert.deepEqual(await finishes("Milotic"), ["holo", "non-holo"], "an ordinary card is still asked about");
});
