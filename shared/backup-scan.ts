// Scans for the cards TCGdex lists without a picture, named by the public Pokémon TCG data list
// (github.com/PokemonTCG/pokemon-tcg-data). Each has a small and a large file.
const SCAN = /^https:\/\/(?:images\.pokemontcg\.io\/[a-z0-9]+\/[A-Za-z0-9_!]+?(?:_hires)?\.png|images\.scrydex\.com\/pokemon\/[a-z0-9]+-[a-z0-9]+\/(?:small|large))$/;

/** Cards that list has no picture of either, by TCGdex id, with the PriceCharting scan of each. Looked at one by one on Dec 23: the English card, with the right number. */
export const inspectedScans: Record<string, string> = {
    "svp-196": "gu7qsahx7w3xuyyg", "2024sv-1": "wq5ljixfclgci3qw", "mep-023": "v7di2q5lovmym62w", "mep-029": "uwk4t7d74pxgqaag", "mep-030": "corrc2jynr23mfrqkdxh",
};
const inspectedUrls = (id: string) => ({ small: `https://storage.googleapis.com/images.pricecharting.com/${id}/240.jpg`, large: `https://storage.googleapis.com/images.pricecharting.com/${id}/1600.jpg` });
/** The small and large files of an inspected scan. */
export const inspectedScanUrls = (tcgdexId: string) => { const id = inspectedScans[tcgdexId]; return id ? inspectedUrls(id) : undefined; };
const inspected = new Map(Object.values(inspectedScans).map(inspectedUrls).flatMap(({ small, large }) => [[small, large], [large, large]] as const));

export const isBackupScan = (url: string) => SCAN.test(url) || inspected.has(url);

/** A scan's small and large files, from its place in the list: "sm35/1" or, for the newest sets, "me55c-4". */
export const backupScanUrls = (scan: string) => scan.includes("/")
    ? { small: `https://images.pokemontcg.io/${scan}.png`, large: `https://images.pokemontcg.io/${scan}_hires.png` }
    : { small: `https://images.scrydex.com/pokemon/${scan}/small`, large: `https://images.scrydex.com/pokemon/${scan}/large` };

/** The large file for a small one; any other address is its own. */
export const largeBackupScan = (url: string) => inspected.get(url) ?? (!isBackupScan(url) || /_hires\.png$|\/large$/.test(url) ? url
    : url.replace(/\.png$/, "_hires.png").replace(/\/small$/, "/large"));
