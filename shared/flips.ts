/** The flips the server's own watch for new listings has found. It reads what's saved and spends nothing. */
export const NEW_QUERY = "New listings";
export const isNewQuery = (query: string) => query.trim().toLowerCase() === NEW_QUERY.toLowerCase();

/** The search that starts from fast-selling cards instead of a set. "Popular cards 2" is its next batch. */
export const POPULAR_QUERY = "Popular cards";
export function popularBatch(query: string): number | null {
    const match = /^popular cards(?: ([1-9]\d?))?$/i.exec(query.trim());
    return match ? Number(match[1] ?? 1) : null;
}
export const popularQuery = (batch: number) => batch > 1 ? `${POPULAR_QUERY} ${batch}` : POPULAR_QUERY;
