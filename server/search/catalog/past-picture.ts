import type { CardSearchRequest } from "../../../shared/card-search.ts";
import { cardPeek } from "./card-peek.ts";

/** The catalog picture of the card a past search was for, from the free catalog only: opening history never costs anything.
 * A chosen edition or finish only gets a picture known to show it, so null means no true one exists.
 * Undefined means the search didn't name one card the catalog knows. */
export async function searchPicture({ name, set, number, edition = "any", finish = "any" }: CardSearchRequest, signal?: AbortSignal, peek = cardPeek): Promise<string | null | undefined> {
    const card = await peek({ name, set, number }, signal);
    if (!card) return undefined;
    // Any edition is pictured as Unlimited when we can, as in Find.
    const wanted = edition === "any" ? card.edition ?? "unlimited" : edition;
    return card.scans.find(scan => scan.edition === wanted && (finish === "any" || scan.finish === finish))?.url
        ?? card.photos[wanted]?.[0] ?? (edition === "any" && card.art?.url || null);
}
