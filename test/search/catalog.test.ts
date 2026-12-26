import assert from "node:assert/strict";
import test from "node:test";
import { createFinishLookup, lookupNamesakes, resolveCatalog, type CatalogDependencies, type CatalogResolution } from "../../server/search/catalog/catalog.ts";
import { StorageUnavailableError } from "../../server/storage/index.ts";
import { PriceResearchBudgetError } from "../../server/pricing/research-budget.ts";

const brief = (id = "base1-4", name = "Charizard", localId = "4") => ({ id, name, localId });
const set = (id = "base1", name = "Base Set", year = 1999, official = 102) => ({ id, name, releaseDate: `${year}-01-09`, cardCount: { official, total: official + 1 } });
const detail = (id = "base1-4", name = "Charizard", localId = "4", setId = "base1") => ({
    id, name, localId, set: { id: setId, name: setId === "base1" ? "Base Set" : "Base Set 2" },
    variants: { holo: true, reverse: false, normal: false, firstEdition: true }, image: "https://assets.tcgdex.net/en/base/base1/4",
});
function fixtures(overrides: Partial<CatalogDependencies> = {}, cards = [brief()], sets = [set()]) {
    const calls: URL[] = [];
    const cache = new Map<string, CatalogResolution>();
    let ready = 0;
    const deps: CatalogDependencies = {
        preferred: null,
        ready: async () => { ready++; }, read: async key => cache.get(key) ?? null,
        write: async (key, value) => { cache.set(key, structuredClone(value)); },
        fetch: async address => {
            const url = new URL(address); calls.push(url);
            if (url.pathname === "/v2/en/cards") return cards;
            if (url.pathname === "/v2/en/sets") return sets;
            if (url.pathname.startsWith("/v2/en/cards/")) {
                const found = cards.find(card => card.id === url.pathname.split("/").at(-1));
                assert.ok(found);
                return detail(found.id, found.name, found.localId, found.id.slice(0, found.id.lastIndexOf("-")));
            }
            const found = sets.find(set => set.id === url.pathname.split("/").at(-1));
            assert.ok(found); return found;
        }, ...overrides,
    };
    return { deps, calls, cache, ready: () => ready };
}
/** The saved catalog answer itself, not the raw TCGdex lookups saved beside it. */
const savedAnswer = (f: { cache: Map<string, CatalogResolution> }) =>
    ([...f.cache.entries()].find(([key]) => key.startsWith("catalog:search-identity:")) ?? [...f.cache.entries()][0]!)[1];

test("a sole finish requires explicit variant flags and consistent detailed variants", async () => {
    for (const [variants, detailed, expected] of [
        [{ holo: true, normal: false, reverse: false }, [{ type: "holo" }], "holo"],
        [{ holo: true, normal: false }, undefined, undefined],
        [{ holo: true, normal: true, reverse: false }, undefined, undefined],
        [{ holo: true, normal: false, reverse: false }, [{ type: "normal" }], undefined],
    ] as const) {
        const f = fixtures(), fetch = f.deps.fetch;
        f.deps.fetch = async (url, signal) => url.includes("/cards/base1-4")
            ? { ...detail(), variants: { wPromo: false, ...variants }, variants_detailed: detailed } : fetch(url, signal);
        const found = await resolveCatalog({ name: "Charizard", number: "4/102" }, f.deps);
        assert.equal(found.candidates.length, 1);
        assert.equal(found.candidates[0]!.exclusiveFinish, expected);
    }
});

test("a name with exactly one printing resolves; a broad name stays unresolved", async () => {
    const single = fixtures();
    const found = await resolveCatalog({ name: "charizard", finish: "holo" }, single.deps);
    assert.equal(found.status, "matched"); assert.equal(found.candidates[0]!.number, "4/102");
    const broad = fixtures({}, [brief(), brief("base2-4", "Charizard", "4")], [set(), set("base2", "Base Set 2", 2000, 130)]);
    assert.deepEqual(await resolveCatalog({ name: "charizard", finish: "holo" }, broad.deps), { status: "skipped", candidates: [], truncated: false });
    assert.ok(!broad.calls.some(url => url.pathname.startsWith("/v2/en/cards/")), "a broad name buys no card details");
});

test("1999 Charizard holo gets catalog-backed number and set, then reuses saved evidence", async () => {
    const f = fixtures();
    const query = { name: "charizard", year: 1999, finish: "holo" } as const;
    const result = await resolveCatalog(query, f.deps);
    assert.equal(result.status, "matched");
    assert.deepEqual(result.candidates[0], { catalogId: "base1-4", name: "Charizard", number: "4/102", set: "Base Set", year: 1999,
        finishes: ["holo"], image: "https://assets.tcgdex.net/en/base/base1/4/low.webp", sourceUrl: "https://api.tcgdex.net/v2/en/cards/base1-4" });
    assert.equal(f.calls.length, 4);
    assert.equal(f.calls[0]!.searchParams.get("releaseDate"), "1999");
    assert.equal(f.calls[1]!.searchParams.get("set.id"), "eq:base1");
    assert.equal(f.calls[1]!.searchParams.get("name"), "charizard");
    assert.equal(f.calls[1]!.searchParams.get("pagination:itemsPerPage"), "81");
    assert.deepEqual(await resolveCatalog(query, f.deps), result);
    assert.equal(f.calls.length, 4); assert.equal(f.ready(), 1);
});

test("Scarlet & Violet 151 finds the set that TCGdex calls 151", async () => {
    for (const name of ["Scarlet & Violet 151", "SV: Scarlet & Violet 151", "151"]) {
        const f = fixtures({}, [brief("sv03.5-6", "Charizard ex", "6")], [set("sv03.5", "151", 2023, 165)]);
        const found = await resolveCatalog({ name: "Charizard ex", number: "6/165", set: name }, f.deps);
        assert.deepEqual([found.status, found.candidates[0]?.number, f.calls[0]!.searchParams.get("name")], ["matched", "6/165", "151"], name);
    }
});
test("a number without a set keeps multiple verified printings ambiguous", async () => {
    const f = fixtures({}, [brief(), brief("base4-4")], [set(), set("base4", "Base Set 2", 2000, 130)]);
    const result = await resolveCatalog({ name: "Charizard", number: "4" }, f.deps);
    assert.equal(result.status, "ambiguous");
    assert.deepEqual(result.candidates.map(card => card.number), ["4/102", "4/130"]);
});

test("a supplied denominator excludes another printing and catalog finish conflicts", async () => {
    const f = fixtures({}, [brief(), brief("base4-4")], [set(), set("base4", "Base Set 2", 2000, 130)]);
    const result = await resolveCatalog({ name: "Charizard", number: "004/102" }, f.deps);
    assert.equal(result.status, "matched"); assert.equal(result.candidates[0]?.catalogId, "base1-4");
    assert.equal((await resolveCatalog({ name: "Charizard", number: "4/102", finish: "reverse-holo" }, f.deps)).status, "not-found");
});

test("unknown numbers are never filled from model memory", async () => {
    const f = fixtures();
    const result = await resolveCatalog({ name: "Charizard", number: "99/102", year: 1999 }, f.deps);
    assert.equal(result.status, "not-found"); assert.equal(result.candidates.length, 0);
    assert.equal(f.calls.length, 2);
});

test("owners and forms in catalog names are preserved", async () => {
    const f = fixtures({}, [brief("base5-4", "Dark Charizard"), brief("xy2-69", "Charizard EX")]);
    assert.equal((await resolveCatalog({ name: "Charizard", number: "4" }, f.deps)).status, "not-found");
    assert.equal(f.calls.length, 1);
});

test("set aliases and name punctuation are normalized before catalog lookup", async () => {
    const f = fixtures({}, [brief("base4-4", "Charizard-GX")], [set("base4", "Base Set 2", 2000, 130)]);
    const result = await resolveCatalog({ name: "Charizard GX", set: "Base Set II" }, f.deps);
    assert.equal(result.status, "matched");
    assert.equal(f.calls[0]?.searchParams.get("name"), "base set 2");
    assert.equal(f.calls[1]?.searchParams.get("name"), "Charizard");
    // TCGdex finds nothing for "ruby sapphire": the "&" is part of the label.
    const ruby = fixtures({}, [], [set("ex1", "Ruby & Sapphire", 2003, 109)]);
    await resolveCatalog({ name: "Delcatty", number: "5/109", set: "EX Ruby and Sapphire" }, ruby.deps);
    assert.deepEqual(ruby.calls.map(call => call.searchParams.get("name")), ["ruby & sapphire", "Delcatty"], "the set is found, so its cards are asked for");
});

test("promos keep their catalog number without a made-up collection denominator", async () => {
    const f = fixtures({}, [brief("basep-4")], [set("basep", "Wizards Black Star Promos", 1999, 53)]);
    const result = await resolveCatalog({ name: "Charizard", set: "Wizards Black Star Promos" }, f.deps);
    assert.equal(result.candidates[0]?.number, "4");
});

test("a requested full fraction excludes promo and unknown-denominator catalog entries", async () => {
    const promo = fixtures({}, [brief("basep-4")], [set("basep", "Wizards Black Star Promos", 1999, 53)]);
    assert.equal((await resolveCatalog({ name: "Charizard", number: "4/102" }, promo.deps)).status, "not-found");
    const unknown = fixtures({}, [brief()], [{ ...set(), cardCount: { official: 0, total: 103 } }]);
    assert.equal((await resolveCatalog({ name: "Charizard", number: "4/102" }, unknown.deps)).status, "not-found");
    assert.equal((await resolveCatalog({ name: "Charizard", number: "4" }, unknown.deps)).status, "matched");
});

test("digital TCG Pocket cards cannot become physical marketplace targets", async () => {
    const f = fixtures({}, [brief("a1-4")], [{ ...set("a1", "Genetic Apex", 2024, 226), serie: { id: "tcgp" } }]);
    assert.equal((await resolveCatalog({ name: "Charizard", year: 2024 }, f.deps)).status, "not-found");
});

test("year and set are checked on details even when provider filtering is wrong", async () => {
    const f = fixtures({}, [brief()], [set("base1", "Base Set", 2000)]);
    assert.equal((await resolveCatalog({ name: "charizard", year: 1999 }, f.deps)).status, "not-found");
    const other = fixtures({}, [brief()], [set("base1", "Base Set 2", 1999)]);
    assert.equal((await resolveCatalog({ name: "charizard", set: "Base Set" }, other.deps)).status, "not-found");
    assert.equal(other.calls.length, 1);
});

test("a bounded candidate page cannot masquerade as one exact match", async () => {
    const cards = Array.from({ length: 9 }, (_, index) => brief(`s${index}-4`));
    const sets = cards.map((_, index) => set(`s${index}`, `Set ${index}`, 2000, 102));
    const f = fixtures({}, cards, sets);
    const result = await resolveCatalog({ name: "charizard", number: "4" }, f.deps);
    assert.equal(result.status, "ambiguous"); assert.equal(result.truncated, true);
    assert.equal(result.candidates.length, 8); assert.equal(f.calls.length, 17);
});

test("storage failures stop before free provider requests and are never reset", async () => {
    const failedRead = fixtures({ read: async () => { throw new StorageUnavailableError(); } });
    await assert.rejects(resolveCatalog({ name: "charizard", year: 1999 }, failedRead.deps), StorageUnavailableError);
    assert.equal(failedRead.calls.length, 0);
    const failedReady = fixtures({ ready: async () => { throw new StorageUnavailableError(); } });
    await assert.rejects(resolveCatalog({ name: "charizard", year: 1999 }, failedReady.deps), StorageUnavailableError);
    assert.equal(failedReady.calls.length, 0);
    const malformed = fixtures({ read: async () => ({ status: "matched", candidates: [] }) });
    await assert.rejects(resolveCatalog({ name: "charizard", year: 1999 }, malformed.deps), StorageUnavailableError);
    assert.equal(malformed.calls.length, 0);
});

test("catalog outages return unavailable without persisting fake empty evidence", async () => {
    const f = fixtures({ fetch: async () => { throw Error("timeout"); } });
    assert.deepEqual(await resolveCatalog({ name: "charizard", year: 1999 }, f.deps), { status: "unavailable", candidates: [], truncated: false });
    assert.equal(f.cache.size, 0);
});

test("caller cancellation reaches catalog transport and prevents requests when already aborted", async () => {
    const controller = new AbortController(); controller.abort();
    const f = fixtures();
    assert.equal((await resolveCatalog({ name: "charizard", year: 1999 }, { ...f.deps, signal: controller.signal })).status, "unavailable");
    assert.equal(f.calls.length, 0);
});

test("catalog-sourced image URLs are allowlisted", async () => {
    for (const image of ["https://untrusted.test/a", "https://assets.tcgdex.net.evil.test/en/base/base1/4", "http://assets.tcgdex.net/en/base/base1/4",
        "https://user:pass@assets.tcgdex.net/en/base/base1/4", "https://assets.tcgdex.net:8443/en/base/base1/4",
        "https://assets.tcgdex.net/en/base/base1/4?redirect=elsewhere", "https://assets.tcgdex.net/en/base/base1/4#fragment",
        "https://assets.tcgdex.net/en/base/base1/%2felsewhere"]) {
        const f = fixtures();
        const original = f.deps.fetch;
        f.deps.fetch = async (url, signal) => {
            const value = await original(url, signal);
            return url.endsWith("/cards/base1-4") ? { ...(value as object), image } : value;
        };
        assert.equal((await resolveCatalog({ name: "charizard", year: 1999 }, f.deps)).candidates[0]?.image, undefined);
    }
});

test("unsafe cached catalog image evidence fails closed without replacement requests", async () => {
    const f = fixtures();
    const query = { name: "charizard", year: 1999 };
    await resolveCatalog(query, f.deps);
    const saved = [...f.cache.values()][0]!;
    saved.candidates[0]!.image = "https://assets.tcgdex.net/en/base/base1/4/low.webp?tracking=value";
    const calls = f.calls.length;
    await assert.rejects(resolveCatalog(query, f.deps), StorageUnavailableError);
    assert.equal(f.calls.length, calls);
});

const pkmnResult = (): CatalogResolution => ({ status: "matched", truncated: false, candidates: [{
    catalogId: "pkmnprices-4521", provider: "PKMNPrices", name: "Charizard", set: "Base Set", number: "004/102", year: null, finishes: ["holo"],
    image: "https://images.pkmnprices.com/cards/4521.jpg", sourceUrl: "https://api.pkmnprices.com/v1/cards/4521",
}] });

test("complete PKMNPrices answers need no second catalog and reuse saved evidence", async () => {
    let preferredCalls = 0;
    const f = fixtures({ preferred: async () => { preferredCalls++; return pkmnResult(); } });
    const query = { name: "Charizard", number: "4/102", set: "Base Set", finish: "holo" } as const;
    const result = await resolveCatalog(query, f.deps);
    assert.deepEqual(result, pkmnResult());
    assert.equal(f.calls.length, 0);
    const calls = f.calls.length;
    assert.deepEqual(await resolveCatalog(query, f.deps), result);
    assert.equal(preferredCalls, 1); assert.equal(f.calls.length, calls); assert.equal(f.ready(), 1);
});

test("a missing primary image alone is enough to fetch an exact backup", async () => {
    const primary = pkmnResult();
    delete primary.candidates[0]!.image;
    const f = fixtures({ preferred: async () => primary });
    const result = await resolveCatalog({ name: "Charizard", number: "4/102" }, f.deps);
    assert.equal(result.candidates[0]!.fallbackImage, "https://assets.tcgdex.net/en/base/base1/4/low.webp");
    assert.equal(result.candidates[0]!.provider, "PKMNPrices");
});

test("complete PKMNPrices edition searches stay on the primary catalog", async () => {
    const f = fixtures({ preferred: async () => pkmnResult() });
    const result = await resolveCatalog({ name: "Charizard", edition: "unlimited" }, f.deps);
    assert.equal(result.candidates[0]?.provider, "PKMNPrices");
    assert.equal(f.calls.length, 0);
});

test("every compatible PKMNPrices printing stays on a complete ambiguous match", async () => {
    const primary = pkmnResult(); primary.status = "ambiguous";
    primary.candidates.push({ ...primary.candidates[0]!, catalogId: "pkmnprices-19037", set: "Base Set (Shadowless)", sourceUrl: "https://api.pkmnprices.com/v1/cards/19037" });
    const f = fixtures({ preferred: async () => structuredClone(primary) });
    const result = await resolveCatalog({ name: "Charizard", number: "4/102", set: "Base Set", finish: "holo" }, f.deps);
    assert.equal(result.status, "ambiguous");
    assert.deepEqual(result.candidates.map(card => [card.catalogId, card.year]), [["pkmnprices-4521", null], ["pkmnprices-19037", null]]);
});

test("the only card of a named set and number is that card, even when the catalog's page left others out", async () => {
    const primary = { ...pkmnResult(), status: "ambiguous" as const, truncated: true };
    const f = fixtures({ preferred: async () => structuredClone(primary) });
    const named = await resolveCatalog({ name: "Charizard", number: "4/102", set: "Base Set", edition: "first-edition", finish: "holo" }, f.deps);
    assert.deepEqual([named.status, named.truncated, named.candidates.length], ["matched", false, 1]);
    const unnamed = await resolveCatalog({ name: "Charizard", number: "4/102" }, f.deps);
    assert.equal(unnamed.status, "ambiguous", "without a set it may still be another one");
});

test("accepted TCGdex evidence is reused before making new paid catalog requests", async () => {
    const f = fixtures();
    const query = { name: "Charizard", year: 1999 };
    const existing = await resolveCatalog(query, f.deps);
    const calls = f.calls.length;
    f.deps.preferred = async () => { throw Error("Must not buy a replacement for accepted cached identity"); };
    assert.deepEqual(await resolveCatalog(query, f.deps), existing);
    assert.equal(f.calls.length, calls);
});

test("an explicit release year is checked with TCGdex while retaining PKMNPrices details, with PKMNPrices' photo first", async () => {
    const f = fixtures({ preferred: async () => pkmnResult() });
    const result = await resolveCatalog({ name: "Charizard", year: 1999, number: "4/102", set: "Base Set", finish: "holo" }, f.deps);
    assert.equal(result.status, "matched");
    assert.deepEqual(result.candidates[0], { ...pkmnResult().candidates[0], year: 1999,
        metadataSourceUrl: "https://api.tcgdex.net/v2/en/cards/base1-4", fallbackImage: "https://assets.tcgdex.net/en/base/base1/4/low.webp" });
    assert.equal(f.calls.length, 4);
});

test("missing primary finish is enriched only by an exact catalog identity", async () => {
    const f = fixtures({ preferred: async () => {
        const result = pkmnResult(); result.candidates[0]!.finishes = []; return result;
    } });
    const result = await resolveCatalog({ name: "Charizard", number: "4/102", finish: "holo" }, f.deps);
    assert.deepEqual(result.candidates[0]?.finishes, ["holo"]);
    assert.equal(result.candidates[0]?.provider, "PKMNPrices");
    assert.equal(result.candidates[0]?.metadataSourceUrl, "https://api.tcgdex.net/v2/en/cards/base1-4");
    const wrong = fixtures({ preferred: async () => pkmnResult() }, [brief("base4-4")], [set("base4", "Base Set 2", 2000, 130)]);
    const different = await resolveCatalog({ name: "Charizard", year: 2000, number: "4" }, wrong.deps);
    assert.equal(different.candidates[0]?.catalogId, "base4-4");
    assert.equal(different.candidates[0]?.image, "https://assets.tcgdex.net/en/base/base1/4/low.webp");
    assert.equal(different.candidates[0]?.provider, undefined);
});

test("unknown primary year never satisfies a requested year when enrichment is unavailable", async () => {
    const f = fixtures({ preferred: async () => pkmnResult(), fetch: async () => { throw Error("offline"); } });
    const result = await resolveCatalog({ name: "Charizard", year: 1999, number: "4/102" }, f.deps);
    assert.equal(result.status, "unavailable"); assert.deepEqual(result.candidates, []); assert.equal(f.cache.size, 0);
});

test("catalog provider outages can fall back, but storage or accounting failures cannot", async () => {
    const f = fixtures({ preferred: async () => { throw Error("provider unavailable"); } });
    assert.equal((await resolveCatalog({ name: "Charizard", year: 1999 }, f.deps)).status, "matched");
    for (const error of [new StorageUnavailableError(), new PriceResearchBudgetError("ledger unavailable", "STATE")]) {
        const stop = fixtures({ preferred: async () => { throw error; } });
        await assert.rejects(resolveCatalog({ name: "Charizard", number: "4/102" }, stop.deps), failure => failure === error);
        assert.equal(stop.calls.length, 0); assert.equal(stop.cache.size, 0);
    }
});

test("unsafe preferred cache data cannot trigger replacement requests", async () => {
    const f = fixtures({ preferred: async () => pkmnResult() });
    const query = { name: "Charizard", number: "4/102" };
    await resolveCatalog(query, f.deps);
    savedAnswer(f).candidates[0]!.image = "https://untrusted.test/card.jpg";
    const callsBefore = f.calls.length;
    f.deps.preferred = async () => { throw Error("must not replace accepted evidence"); };
    await assert.rejects(resolveCatalog(query, f.deps), StorageUnavailableError);
    assert.equal(f.calls.length, callsBefore);
});

test("cached partial numbers cannot satisfy full fractions or trigger replacement work", async () => {
    for (const path of ["tcgdex-only", "preferred"] as const) {
        let preferredCalls = 0;
        const preferred = async () => { preferredCalls++; return pkmnResult(); };
        const f = fixtures({ preferred: path === "preferred" ? preferred : null });
        const query = { name: "Charizard", number: "4/102" };
        await resolveCatalog(query, f.deps);
        const saved = savedAnswer(f);
        const callsBefore = f.calls.length, paidBefore = preferredCalls;
        for (const number of ["4", "4/130", "4/TG102"]) {
            saved.candidates[0]!.number = number;
            const snapshot = structuredClone([...f.cache.entries()]);
            await assert.rejects(resolveCatalog(query, f.deps), StorageUnavailableError);
            assert.equal(f.calls.length, callsBefore);
            assert.equal(preferredCalls, paidBefore);
            assert.deepEqual([...f.cache.entries()], snapshot);
        }
    }
});

test("invalid preferred number evidence is discarded before the fallback result is used", async () => {
    const f = fixtures({ preferred: async () => {
        const result = pkmnResult(); result.candidates[0]!.number = "4"; return result;
    } }, [brief("basep-4")], [set("basep", "Wizards Black Star Promos", 1999, 53)]);
    const result = await resolveCatalog({ name: "Charizard", number: "4/102" }, f.deps);
    assert.equal(result.status, "not-found"); assert.deepEqual(result.candidates, []);
    assert.ok([...f.cache.values()].every(value => value.candidates.length === 0));
});

test("edition filtering reuses the saved catalog answer without repurchasing or rewriting it", async () => {
    let preferredCalls = 0;
    const primary = pkmnResult();
    delete primary.candidates[0]!.image;
    primary.status = "ambiguous";
    primary.candidates.push({ ...primary.candidates[0]!, catalogId: "pkmnprices-19037", set: "Base Set (Shadowless)", sourceUrl: "https://api.pkmnprices.com/v1/cards/19037" });
    const f = fixtures({ preferred: async query => { preferredCalls++; assert.equal(query.edition, undefined); return primary; } });
    const query = { name: "Charizard", number: "4/102", set: "Base Set", finish: "holo" } as const;
    assert.equal((await resolveCatalog(query, f.deps)).candidates.length, 2);
    const snapshot = structuredClone([...f.cache.entries()]), callsBefore = f.calls.length;
    const unlimited = await resolveCatalog({ ...query, edition: "unlimited" }, f.deps);
    assert.equal(unlimited.status, "matched"); assert.equal(unlimited.candidates.length, 1);
    assert.equal(unlimited.candidates[0]?.catalogId, "pkmnprices-4521");
    assert.equal(unlimited.candidates[0]?.edition, undefined); // Generic set artwork is not proof of Unlimited.
    const any = await resolveCatalog({ ...query, edition: "any" }, f.deps);
    assert.equal(any.candidates.length, 2); assert.equal(any.candidates[1]?.edition, "shadowless");
    assert.equal(preferredCalls, 1); assert.equal(f.calls.length, callsBefore);
    assert.deepEqual([...f.cache.entries()], snapshot);
});

test("explicit printing identity cannot be blindly enriched from a generic catalog record", async () => {
    const f = fixtures({ preferred: async () => {
        const result = pkmnResult(); result.candidates[0]!.set = "Base Set (Shadowless)"; return result;
    } });
    const result = await resolveCatalog({ name: "Charizard", year: 1999, number: "4/102" }, f.deps);
    assert.equal(result.candidates[0]?.catalogId, "base1-4");
    assert.equal(result.candidates[0]?.provider, undefined);
});

test("invalid cached edition labels fail closed before any provider work", async () => {
    const f = fixtures({ preferred: async () => pkmnResult() });
    const query = { name: "Charizard", number: "4/102" };
    await resolveCatalog(query, f.deps);
    const saved = savedAnswer(f).candidates[0]!;
    Object.assign(saved, { edition: "unrecognized" });
    const callsBefore = f.calls.length;
    await assert.rejects(resolveCatalog(query, f.deps), StorageUnavailableError);
    Object.assign(saved, { set: "Base Set (Shadowless)", edition: "unlimited" });
    await assert.rejects(resolveCatalog(query, f.deps), StorageUnavailableError);
    assert.equal(f.calls.length, callsBefore);
});

test("a name with Unlimited scopes the catalog before pagination and preserves other valid printings", async () => {
    let broad = 0;
    const f = fixtures({ preferred: async () => { broad++; return null; } }, [
        ...Array.from({ length: 10 }, (_, i) => brief("modern-" + i, "Mewtwo", String(i))),
        brief("base1-10", "Mewtwo", "10"), brief("gym2-14", "Rocket's Mewtwo", "14"),
    ]);
    const query = { name: "Mewtwo", edition: "unlimited" } as const;
    const result = await resolveCatalog(query, f.deps);
    assert.equal(result.status, "matched");
    assert.deepEqual(result.candidates.map(c => [c.set, c.number, c.year, c.finishes]), [["Base Set", "10/102", 1999, ["holo"]]]);
    assert.equal(broad, 1);
    assert.match(f.calls[0]!.searchParams.get("set.id")!, /^eq:base1\|/);
    assert.equal(f.calls.length, 3);
    assert.deepEqual(await resolveCatalog({ ...query, edition: "first-edition" }, f.deps), result);
    assert.equal(f.calls.length, 3);
    await resolveCatalog({ ...query, edition: "shadowless" }, f.deps);
    assert.equal(f.calls[3]!.searchParams.get("set.id"), "eq:base1");
    await resolveCatalog({ name: "Mewtwo" }, f.deps);
    assert.equal(broad, 3);
});

test("edition-only searches offer a choice across matching sets and stay specific for Shadowless", async () => {
    const f = fixtures({}, [brief("base1-58", "Pikachu", "58"), brief("base2-60", "Pikachu", "60")],
        [set(), set("base2", "Jungle", 1999, 64)]);
    const result = await resolveCatalog({ name: "Pikachu", edition: "unlimited" }, f.deps);
    assert.equal(result.status, "ambiguous");
    assert.deepEqual(result.candidates.map(c => c.number), ["58/102", "60/64"]);
    const shadowless = await resolveCatalog({ name: "Pikachu", edition: "shadowless" }, f.deps);
    assert.deepEqual(shadowless.candidates.map(c => c.number), ["58/102"]);
});

test("the finish lookup leaves a catalog that is down alone for five minutes", async () => {
    let calls = 0, clock = 0, status: CatalogResolution["status"] = "unavailable";
    const card = { catalogId: "base1-4", name: "Charizard", number: "4/102", set: "Base Set", year: 1999, finishes: ["holo" as const],
        exclusiveFinish: "holo" as const, sourceUrl: "https://api.tcgdex.net/v2/en/cards/base1-4" };
    const lookup = createFinishLookup({ now: () => clock, resolve: async (_query, options) => {
        // During the pause the catalog's own fetch is replaced, so nothing is asked of it.
        if (options?.fetch) { await assert.rejects(options.fetch("", new AbortController().signal)); return { status: "unavailable", truncated: false, candidates: [] }; }
        calls++;
        return { status, truncated: false, candidates: status === "matched" ? [card] : [] };
    } });
    assert.equal(await lookup("Charizard", "4/102"), undefined);
    status = "matched";
    assert.equal(await lookup("Charizard", "4/102"), undefined);
    assert.equal(calls, 1);
    clock = 5 * 60_000;
    assert.equal((await lookup("Charizard", "4/102"))?.exclusiveFinish, "holo");
    assert.equal(calls, 2);
});

test("a canceled finish lookup does not pause the next one", async () => {
    let calls = 0;
    const stop = new AbortController();
    const lookup = createFinishLookup({ now: () => 0, resolve: async (_query, options) => {
        if (++calls === 1) await new Promise<void>(done => options!.signal!.addEventListener("abort", () => done()));
        return { status: calls === 1 ? "unavailable" : "not-found", truncated: false, candidates: [] };
    } });
    const first = lookup("Charizard", "4/102", stop.signal);
    setTimeout(() => stop.abort(new Error("stopped")), 5);
    await assert.rejects(first, /stopped/);
    await lookup("Charizard", "4/102");
    assert.equal(calls, 2);
});

test("an outage for one card leaves another card's saved finishes usable, without new requests", async () => {
    let down = false, requests = 0;
    const saved = new Map<string, unknown>();
    const good = fixtures();
    const lookup = createFinishLookup({ now: () => 0, read: async key => saved.get(key) ?? null, write: async (key, value) => { saved.set(key, structuredClone(value)); },
        resolve: (query, options) => resolveCatalog(query, { ready: async () => {}, fetch: async (url, signal) => {
            requests++;
            if (down) throw new Error("offline");
            return good.deps.fetch(url, signal);
        }, ...options }) });
    assert.equal((await lookup("Charizard", "4/102"))?.catalogId, "base1-4");
    down = true;
    assert.equal(await lookup("Mewtwo", "10/102"), undefined);
    const before = requests;
    assert.equal((await lookup("Charizard", "4/102"))?.catalogId, "base1-4", "the saved record still counts");
    assert.equal(await lookup("Blastoise", "2/102"), undefined);
    assert.equal(requests, before, "nothing new is asked during the pause");
});

test("a slow saved-answer read can't hold a review past the finish lookup's wait", async () => {
    const lookup = createFinishLookup({ wait: 20, read: () => new Promise(done => setTimeout(() => done(null), 400)), write: async () => {},
        resolve: (query, options) => resolveCatalog(query, { ready: async () => {}, fetch: async () => [], ...options }) });
    const started = performance.now();
    assert.equal(await lookup("Charizard", "4/102"), undefined);
    assert.ok(performance.now() - started < 300);
});

test("the ex can be left off a name only when asked for, with its set and full number", async () => {
    const cards = [brief("base1-4", "Charizard ex")], named = { name: "Charizard", set: "Base Set", number: "4/102" };
    const f = fixtures({}, cards);
    assert.equal((await resolveCatalog(named, f.deps)).status, "not-found");
    assert.equal((await resolveCatalog({ ...named, formOptional: true }, f.deps)).candidates[0]?.name, "Charizard ex", "the saved miss isn't reused");
    assert.equal((await resolveCatalog({ ...named, number: "4", formOptional: true }, fixtures({}, cards).deps)).status, "not-found");
});

test("the cards that share a name in one set are listed only when the catalog has them all", async () => {
    const card = (number: string, set = "Expedition Base Set") => ({ catalogId: `ecard1-${number}`, name: "Blastoise", number, set, year: 2002, finishes: ["holo"], sourceUrl: "" }) as never;
    const ask = (status: "matched" | "ambiguous" | "not-found" | "unavailable", candidates: never[], truncated = false) =>
        lookupNamesakes("Blastoise", "Expedition Base Set", undefined, async query => { assert.deepEqual(query, { name: "Blastoise", set: "Expedition Base Set" }); return { status, candidates, truncated }; });
    assert.equal((await ask("ambiguous", [card("4/165"), card("36/165")]))?.length, 2);
    assert.equal((await ask("matched", [card("4/165")]))?.length, 1);
    assert.equal(await ask("ambiguous", [card("4/165"), card("36/165")], true), null, "a page left some out");
    assert.equal(await ask("ambiguous", [card("4/165"), card("2/102", "Base Set")]), null, "another set's card came along");
    for (const status of ["not-found", "unavailable"] as const) assert.equal(await ask(status, []), null, status);
});
