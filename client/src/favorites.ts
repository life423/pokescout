import catalog from "./popular-cards.json" with { type: "json" };

export type Favorite = (typeof catalog.cards)[number];

/** Each printing can lead a draw. Keep repeated names out of the row and its next shuffle. */
export function drawFavorites(previous: readonly Favorite[] = [], random = Math.random): Favorite[] {
    const picks: Favorite[] = [];
    let pool = catalog.cards.filter(card => !previous.some(old => old.name === card.name));
    while (picks.length < 3 && pool.length) {
        const pick = pool[Math.floor(random() * pool.length)]!;
        picks.push(pick);
        pool = pool.filter(card => card.name !== pick.name);
    }
    return picks;
}
