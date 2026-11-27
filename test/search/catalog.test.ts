import assert from "node:assert/strict";
import test from "node:test";
import { resolveCatalog, type CatalogDependencies, type CatalogResolution } from "../../server/search/catalog.ts";
import { StorageUnavailableError } from "../../server/storage/index.ts";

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

test("a name-only search bypasses catalog storage and network", async () => {
    const f = fixtures({ read: async () => { throw Error("must not read"); } });
    assert.deepEqual(await resolveCatalog({ name: "charizard", finish: "holo" }, f.deps), { status: "skipped", candidates: [], truncated: false });
    assert.equal(f.ready(), 0); assert.equal(f.calls.length, 0);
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
    const f = fixtures();
    const original = f.deps.fetch;
    f.deps.fetch = async (url, signal) => {
        const value = await original(url, signal);
        return url.endsWith("/cards/base1-4") ? { ...(value as object), image: "https://untrusted.test/a" } : value;
    };
    assert.equal((await resolveCatalog({ name: "charizard", year: 1999 }, f.deps)).candidates[0]?.image, undefined);
});
