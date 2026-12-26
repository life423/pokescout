import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { PutAwayStore } from "./put-away.ts";
import { unfinishedId, unfinishedRecord } from "./record.ts";
import { remember, type PastSearches } from "./store.ts";

type Owner = string | null | undefined;
/** Find searches that ended without an answer. Each is one line however often it was tried, and leaves the list once the same search works. */
export function unfinishedSearches(history: Pick<PastSearches, "save" | "list">, marks: Pick<PutAwayStore, "put">) {
    return {
        /** `refused`: the words themselves weren't understood, so trying them again would end the same way. */
        failed: (owner: Owner, criteria: CardSearchRequest, reason: string, refused = false) => remember(history, owner, () => unfinishedRecord(criteria, reason, refused, new Date())),
        async worked(owner: Owner, criteria: CardSearchRequest): Promise<void> {
            const id = unfinishedId(criteria);
            if (owner && (await history.list(owner, { only: [id], limit: 1 })).length) await marks.put(owner, [id], "deleted");
        },
    };
}
