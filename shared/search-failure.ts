/** Search-wide safety failures stop dispatch. Individual listing failures do not. */
export class SearchRequestFailure extends Error {
    constructor(message: string, public readonly scope: "listing" | "search" | "limit" = "listing") { super(message); }
}

export class UnresolvedPhotoCheck extends SearchRequestFailure {
    constructor(public readonly stage: "initial" | "deep") { super("This photo check already started and has no matching saved answer."); }
}
