/** The middle value, or halfway between the middle two. Empty input gives NaN. */
export function median(values: readonly number[]): number {
    const sorted = [...values].sort((a, b) => a - b), middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle]! : (sorted[middle - 1]! + sorted[middle]!) / 2;
}
