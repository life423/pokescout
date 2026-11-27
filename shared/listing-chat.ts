export interface ListingChatMessage { role: "user" | "assistant"; text: string }
export interface ListingChatResponse {
    listingId: string;
    answer: string;
    /** Indices in the saved review's photos, not indices in a thumbnail subset. */
    photoIndices: number[];
    sourceFingerprint: string;
    checkedAt: string;
}
