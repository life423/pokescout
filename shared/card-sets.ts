/** One printing of a named card, for choosing it by its picture. */
export interface CardPrinting { id: string; name: string; set: string; year: number; number: string; image?: string; /** Its whole name is the one asked for: Charizard, not Charizard ex. */ exact: boolean }
