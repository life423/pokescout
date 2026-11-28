import assert from "node:assert/strict";
import test from "node:test";
import { resolveCatalog, type CatalogDependencies, type CatalogResolution } from "../../server/search/catalog.ts";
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

test("PKMNPrices identity gains TCGdex's release year and backup photo, then reuses saved evidence", async () => {
    let preferredCalls = 0;
    const f = fixtures({ preferred: async () => { preferredCalls++; return pkmnResult(); } });
    const query = { name: "Charizard", number: "4/102", set: "Base Set", finish: "holo" } as const;
    const result = await resolveCatalog(query, f.deps);
    assert.deepEqual(result, { ...pkmnResult(), candidates: [{ ...pkmnResult().candidates[0]!, year: 1999,
        metadataSourceUrl: "https://api.tcgdex.net/v2/en/cards/base1-4", fallbackImage: "https://assets.tcgdex.net/en/base/base1/4/low.webp" }] });
    const calls = f.calls.length;
    assert.deepEqual(await resolveCatalog(query, f.deps), result);
    assert.equal(preferredCalls, 1); assert.equal(f.calls.length, calls); assert.equal(f.ready(), 2); // once per catalog
});

test("every PKMNPrices printing stays even when TCGdex knows only one of them", async () => {
    const primary = pkmnResult(); primary.status = "ambiguous";
    primary.candidates.push({ ...primary.candidates[0]!, catalogId: "pkmnprices-19037", set: "Base Set (Shadowless)", sourceUrl: "https://api.pkmnprices.com/v1/cards/19037" });
    const f = fixtures({ preferred: async () => structuredClone(primary) });
    const result = await resolveCatalog({ name: "Charizard", number: "4/102", set: "Base Set", finish: "holo" }, f.deps);
    assert.equal(result.status, "ambiguous");
    assert.deepEqual(result.candidates.map(card => [card.catalogId, card.year]), [["pkmnprices-4521", 1999], ["pkmnprices-19037", null]]);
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

test("an explicit release year is checked with TCGdex while retaining PKMNPrices artwork and provenance", async () => {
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
    for (const path of ["legacy-direct", "legacy-preferred", "preferred"] as const) {
        let preferredCalls = 0;
        const preferred = async () => { preferredCalls++; return pkmnResult(); };
        const f = fixtures({ preferred: path === "preferred" ? preferred : null });
        const query = { name: "Charizard", number: "4/102" };
        await resolveCatalog(query, f.deps);
        const saved = savedAnswer(f);
        const callsBefore = f.calls.length, paidBefore = preferredCalls;
        if (path === "legacy-preferred") f.deps.preferred = preferred;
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

test("edition filtering and artwork hydration reuse accepted neutral cache without repurchasing or rewriting it", async () => {
    let preferredCalls = 0;
    const primary = pkmnResult();
    delete primary.candidates[0]!.image;
    primary.status = "ambiguous";
    primary.candidates.push({ ...primary.candidates[0]!, catalogId: "pkmnprices-19037", set: "Base Set (Shadowless)", sourceUrl: "https://api.pkmnprices.com/v1/cards/19037" });
    const f = fixtures({ preferred: async query => { preferredCalls++; assert.equal(query.edition, undefined); return primary; } });
    const query = { name: "Charizard", number: "4/102", set: "Base Set", finish: "holo" } as const;
    assert.equal((await resolveCatalog(query, f.deps)).candidates.length, 2);
    const snapshot = structuredClone([...f.cache.entries()]), callsBefore = f.calls.length;
    const read = f.deps.read;
    const image = "https://images.pkmnprices.com/cards/800fb58f375d90e8.webp";
    f.deps.read = async (key, age) => {
        if (key === "pkmnprices:/cards/4521?currency=usd") return { id: 4521, name: "Charizard", number: "004", total_set_number: "102", set: { id: 1, name: "Base Set" }, image_url: image };
        if (key === "pkmnprices:/cards/19037?currency=usd") return { id: 19037, name: "Charizard", number: "004", total_set_number: "102", set: { id: 2, name: "Base Set (Shadowless)" }, image_url: image };
        return read(key, age);
    };
    const unlimited = await resolveCatalog({ ...query, edition: "unlimited" }, f.deps);
    assert.equal(unlimited.status, "matched"); assert.equal(unlimited.candidates.length, 1);
    assert.equal(unlimited.candidates[0]?.catalogId, "pkmnprices-4521");
    assert.equal(unlimited.candidates[0]?.edition, undefined); // Generic set artwork is not proof of Unlimited.
    assert.equal(unlimited.candidates[0]?.image, image);
    const any = await resolveCatalog({ ...query, edition: "any" }, f.deps);
    assert.equal(any.candidates.length, 2); assert.equal(any.candidates[1]?.edition, "shadowless");
    assert.equal(any.candidates[1]?.image, image);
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

test("invalid cached edition labels fail closed before artwork hydration or provider work", async () => {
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
