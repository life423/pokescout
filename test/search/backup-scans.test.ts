import assert from "node:assert/strict";
import test from "node:test";
import { backupScanUrls, inspectedScans, isBackupScan, largeBackupScan } from "../../shared/backup-scan.ts";
import type { CatalogChoice } from "../../shared/search-plan.ts";
import { backupScan, reprintScan, withBackupScan } from "../../server/search/backup-scans.ts";
import saved from "../../server/search/backup-scans.json" with { type: "json" };

const TCGDEX = "https://api.tcgdex.net/v2/en/cards/";
const card = (over: Partial<CatalogChoice>): CatalogChoice => ({ catalogId: "sm3.5-1", name: "Bulbasaur", number: "1/73", set: "Shining Legends", year: 2017, finishes: ["non-holo"], sourceUrl: `${TCGDEX}sm3.5-1`, ...over });

test("every saved scan makes addresses the page accepts, and none is for a set printed in two editions", () => {
    const entries = Object.entries({ ...saved.cards, ...saved.reprints });
    assert.ok(entries.length > 850);
    for (const [id, scan] of entries) {
        const { small, large } = backupScanUrls(scan);
        assert.ok(isBackupScan(small) && isBackupScan(large), id);
        assert.equal(largeBackupScan(small), large);
        assert.equal(largeBackupScan(large), large);
        assert.doesNotMatch(id, /^(?:base[1235]|gym\d|neo\d)-/);
    }
});

test("only the two scan hosts count, with nothing added to the address", () => {
    for (const url of ["http://images.pokemontcg.io/sm35/1.png", "https://images.pokemontcg.io.evil.test/sm35/1.png", "https://images.pokemontcg.io/sm35/1.png?x=1", "https://images.pokemontcg.io/../1.png",
        "https://images.scrydex.com/pokemon/me55c-4/huge"]) assert.equal(isBackupScan(url), false, url);
    assert.equal(largeBackupScan("https://assets.tcgdex.net/en/sm/sm3/1/low.webp"), "https://assets.tcgdex.net/en/sm/sm3/1/low.webp");
});

test("a catalog card without a picture gets its scan, and one with a picture keeps it", () => {
    assert.equal(withBackupScan(card({})).image, "https://images.pokemontcg.io/sm35/1.png");
    const own = card({ image: "https://assets.tcgdex.net/en/sm/sm3.5/1/low.webp" });
    assert.equal(withBackupScan(own), own);
    const unknown = card({ catalogId: "tk-hs-r-1" });
    assert.equal(withBackupScan(unknown), unknown);
});

test("a card PKMNPrices named keeps its own picture and gets the scan as its backup", () => {
    const priced = card({ provider: "PKMNPrices", catalogId: "pkmnprices-9", sourceUrl: "https://api.pkmnprices.com/v1/cards/9", image: "https://images.pkmnprices.com/cards/9.webp", metadataSourceUrl: `${TCGDEX}exu-%253F` });
    const found = withBackupScan(priced);
    assert.equal(found.image, priced.image);
    assert.equal(found.fallbackImage, "https://images.pokemontcg.io/ex10/question.png");
    const { metadataSourceUrl: _, ...alone } = priced;
    assert.equal(withBackupScan(alone).fallbackImage, undefined);
});

test("reprints are matched to the reprint's own scan, not the first printing's", () => {
    assert.equal(backupScan("cel25cc-CC002")?.small, "https://images.pokemontcg.io/cel25c/4_A.png");
    const shown = (set: string, name: string, number: string | null) => reprintScan({ set, name, number })?.small;
    assert.equal(shown("ME: 30th Celebration Classic Collection", "Charizard", "4/102"), "https://images.scrydex.com/pokemon/me55c-4/small");
    assert.equal(shown("Celebrations: Classic Collection", "Claydol", "15/106"), "https://images.pokemontcg.io/cel25c/15_D.png");
    assert.equal(shown("Celebrations: Classic Collection", "Venusaur", "15/102"), "https://images.pokemontcg.io/cel25c/15_A.png");
    for (const other of [shown("Base Set", "Charizard", "4/102"), shown("ME: 30th Celebration", "Charizard", "4/102"), shown("30th Classic Collection", "Charizard", "5/102"), shown("30th Classic Collection", "Charizard", null)]) assert.equal(other, undefined);
});

test("a card the list has no picture of gets its inspected scan, and no other PriceCharting address counts", () => {
    for (const id of Object.keys(inspectedScans)) {
        const { small, large } = backupScan(id)!;
        assert.equal(id in saved.cards, false, id);
        assert.ok(isBackupScan(small) && isBackupScan(large), id);
        assert.equal(largeBackupScan(small), large);
        assert.equal(largeBackupScan(large), large);
    }
    assert.match(withBackupScan(card({ catalogId: "mep-023", name: "Mega Charizard X ex", number: "023", set: "MEP Black Star Promos" })).image!, /\/240\.jpg$/);
    assert.equal(isBackupScan("https://storage.googleapis.com/images.pricecharting.com/unseen/240.jpg"), false);
});
