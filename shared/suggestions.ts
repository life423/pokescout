import type { CardPrinting } from "./card-sets.ts";

/** A set, a card, or one of its saved conditions that finishes what is being typed. `value` is what goes in the box. */
export interface Suggestion { kind: "set" | "card" | "condition"; name: string; detail: string; value: string; images: string[] }
/** `partial` answers are missing pictures or prices that weren't in yet, so they aren't kept. */
export interface SuggestAnswer { suggestions: Suggestion[]; partial?: boolean }
export interface SetCardsAnswer { cards: CardPrinting[]; partial?: boolean }
