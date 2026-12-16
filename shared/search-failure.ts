/** Search-wide safety failures stop dispatch. Individual listing failures do not. */
export class SearchRequestFailure extends Error {
    constructor(message: string, public readonly scope: "listing" | "search" | "limit" = "listing") { super(message); }
}
