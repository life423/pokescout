import test from "node:test";
import assert from "node:assert/strict";
import { findCardForValue, printingFrom, printingsFromChoices } from "../../server/value/service.ts";
import { checkSales } from "../../server/value/clean.ts";
import type { CatalogChoice, SearchPlan } from "../../shared/search-plan.ts";
import type { SoldSale, ValueTarget } from "../../shared/market-value.ts";

const cards = [
    { name: "Abra", number: "043", first: 19014, normal: 12883, foil: false },
    { name: "Charizard", number: "004", first: 19092, normal: 12927, foil: true },
    { name: "Machamp", number: "008", first: 32321, normal: null, foil: true },
];

for (const { name, number, first, normal, foil } of cards) {
    const finish = foil ? "holo" : "non-holo";
    const detail = (id: number) => ({
        name, number, id, total_set_number: 102, rarity: foil ? "Holo Rare" : "Common",
        set: { name: !normal ? "Deck Exclusives" : id === first ? "Base Set (Shadowless)" : "Base Set" },
        prices: (id === normal ? [foil ? "Holofoil" : "Normal"] :
            (normal ? ["1st Edition", "Unlimited"] : ["1st Edition"]).map(label => label + (foil ? " Holofoil" : ""))).map(variant => ({ variant })),
    });
    const choice = (id: number): CatalogChoice => ({ name, number: number + "/102", set: detail(id).set.name,
        catalogId: "pkmnprices-" + id, finishes: [], year: null, sourceUrl: "" });
    const get = async (path: string) => detail(Number(path.match(/cards\/(\d+)/)![1]));
    test(name + " honors typed editions even when the initial match misses the edition", async () => {
        // Model a dated catalog match for the exact set. A Deck Exclusives
        // record alone cannot establish a dated Base Set Machamp.
        const dated: CatalogChoice = { ...choice(normal ?? first), year: 1999, finishes: [finish] };
        const plan: SearchPlan = { input: name, criteria: { name, set: dated.set }, year: 1999, source: "ai",
            requiresReview: false, catalogStatus: "matched", choices: [dated], notes: [] };
        const deps = { plan: async () => plan, get, printings: async () => printingsFromChoices([choice(first)], get) };
        for (const edition of ["1st edition", "1st ed", "Unlimited"]) {
            const premium = edition !== "Unlimited";
            for (const year of [1999, null]) {
                const set = year ? dated.set : "Base Set";
                const { options } = await findCardForValue([year, set, edition, name].join(" "), undefined, {
                    ...deps, plan: async () => ({ ...plan, year, criteria: { name, set }, choices: [{ ...dated, year }] }),
                });
                assert.deepEqual(options.map(o => [o.catalogId, o.firstEdition, o.finish]),
                    premium || normal ? [["pkmnprices-" + (premium ? first : normal), premium, finish]] : []);
            }
        }
        assert.equal(printingFrom(detail(first), finish, !!normal).edition, "first-edition");
        const missing = await findCardForValue("1st ed " + name, undefined, { ...deps, plan: async () => ({ ...plan, choices: [] }), printings: async () => [] });
        assert.deepEqual(missing.options, []);
        for (const year of [null, 2000]) {
            const unverified = await findCardForValue("1999 " + dated.set + " 1st ed " + name, undefined, {
                ...deps, plan: async () => ({ ...plan, choices: [{ ...dated, year }] }),
            });
            assert.deepEqual(unverified.options, []);
        }
    });
    for (const target of [{ kind: "raw", condition: "any" }, { kind: "graded", grader: "PSA", grade: "9", qualifier: null }] as const satisfies readonly ValueTarget[]) {
        test(name + " separates " + target.kind + " sales by title", () => {
            const graded = target.kind === "graded";
            const sales: SoldSale[] = ["1st Edition", "1st Ed", "Unlimited", "Shadowless", "1st Edition Shadowless", "", "1st Ed Unlimited"].map((label, id) => ({
                id: id + 1, title: [name, number + "/102", label, graded ? "PSA 9" : "NM"].join(" "),
                price: 40, currency: "USD", soldOn: "2026-12-10", saleType: "fixed_price", grader: graded ? "PSA" : null,
                grade: graded ? "9" : null, qualifier: null, variant: id === 5 ? detail(first).prices[0]!.variant : null,
                attribution: "exact", sellerCountry: "US", url: null, itemId: null,
            }));
            const accepted = (id: number) => checkSales(sales, printingFrom(detail(id), finish, id === first), target)
                .filter(row => row.counted).map(row => row.id).sort();
            assert.deepEqual(accepted(first), [1, 2]);
            if (normal) assert.deepEqual(accepted(normal), [3]);
        });
    }
}
