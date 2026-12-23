/** A positive price in whole cents. */
export function money(value: number | null): value is number {
    return value !== null && value > 0 && Number.isSafeInteger(Math.round(100 * value))
        && Math.round(100 * value) / 100 === value;
}
