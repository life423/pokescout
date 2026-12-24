/** One printing of a named card, for choosing it by its picture. */
export interface CardPrinting { id: string; name: string; set: string; year: number; number: string; image?: string; /** Its whole name is the one asked for: Charizard, not Charizard ex. */ exact: boolean; /** No catalog has a picture of it. */ missing?: boolean }

/** One choice of set: a card of that name in that set, with the picture that shows it. */
export interface SetPick { key: string; name: string; set: string; year: number; exact: boolean; cards: CardPrinting[]; image?: string }
/** The cards grouped by set. Another card with the name in it, like Charizard ex, is its own choice. */
export function setPicks(cards: readonly CardPrinting[]): SetPick[] {
    const picks = new Map<string, SetPick>();
    for (const card of cards) {
        const key = JSON.stringify([card.set, card.name]), pick = picks.get(key);
        if (pick) { pick.cards.push(card); pick.image ??= card.image; }
        else picks.set(key, { key, name: card.name, set: card.set, year: card.year, exact: card.exact, cards: [card], image: card.image });
    }
    return [...picks.values()];
}
/** What the picker shows: a set with the very card asked for is one picture, without the EX, V or trainer cards beside it.
 * They are still found by number. */
export const shownPicks = (picks: readonly SetPick[]) => {
    const exact = new Set(picks.filter(pick => pick.exact).map(pick => pick.set));
    return picks.filter(pick => pick.exact || !exact.has(pick.set));
};
/** The card whose picture stands for its set. */
export const shownCard = (pick: SetPick) => pick.cards.find(card => card.image) ?? pick.cards[0]!;
