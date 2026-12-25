import catalog from "../../popular-cards.json" with { type: "json" };

export type Favorite = (typeof catalog.cards)[number];

/** Each printing can lead a draw. Keep repeated names out of the row and its next shuffle. */
export function drawFavorites(previous: readonly Favorite[] = [], random = Math.random, available = catalog.cards): Favorite[] {
    const picks: Favorite[] = [];
    let pool = available.filter(card => !previous.some(old => old.name === card.name));
    while (picks.length < 3 && pool.length) {
        const pick = pool[Math.floor(random() * pool.length)]!;
        picks.push(pick);
        pool = pool.filter(card => card.name !== pick.name);
    }
    return picks;
}

/** The local server publishes only complete snapshots. Never fetch a third-party ranking from the browser. */
export async function loadFavorites(signal: AbortSignal): Promise<Favorite[]> {
    try {
        const response = await fetch("/favorites/catalog.json", { signal: AbortSignal.any([signal, AbortSignal.timeout(2000)]) });
        if (response.ok) {
            const { cards } = await response.json();
            if (Array.isArray(cards) && cards.length === 200) return cards;
        }
    } catch { /* A standalone preview or disconnected server can still show the bundled set. */ }
    return catalog.cards;
}
