// Scans for the cards TCGdex lists without a picture, named by the public Pokémon TCG data list
// (github.com/PokemonTCG/pokemon-tcg-data) or, for the sets it leaves out, found on Scrydex, which keeps that list. Each has a small and a large file.
const SCAN = /^https:\/\/(?:images\.pokemontcg\.io\/[a-z0-9]+\/[A-Za-z0-9_!]+?(?:_hires)?\.png|images\.scrydex\.com\/pokemon\/[a-z0-9]+-[A-Za-z0-9]+\/(?:small|large))$/;

export const isBackupScan = (url: string) => SCAN.test(url);

/** A scan's small and large files, from its place in the list: "sm35/1" or, on Scrydex, "me55c-4". */
export const backupScanUrls = (scan: string) => scan.includes("/")
    ? { small: `https://images.pokemontcg.io/${scan}.png`, large: `https://images.pokemontcg.io/${scan}_hires.png` }
    : { small: `https://images.scrydex.com/pokemon/${scan}/small`, large: `https://images.scrydex.com/pokemon/${scan}/large` };

/** The small file (about 245 by 340) behind a TCGdex or backup scan's address, a quarter of the bytes or less. Null when there is only one size. */
export function smallScan(url: string): string | null {
    const small = /^https:\/\/assets\.tcgdex\.net\//.test(url) ? url.replace(/\/high\.webp$/, "/low.webp") : isBackupScan(url) ? url.replace(/_hires\.png$/, ".png").replace(/\/large$/, "/small") : url;
    return small === url ? null : small;
}

/** The large file for a small one; any other address is its own. */
export const largeBackupScan = (url: string) => !isBackupScan(url) || /_hires\.png$|\/large$/.test(url) ? url
    : url.replace(/\.png$/, "_hires.png").replace(/\/small$/, "/large");
