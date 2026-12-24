import type { PokescoutPrice, ValueTarget } from "../market-value.ts";
import type { PokescoutReference } from "./contracts.ts";

/**
 * The offer's starting price from Check value's Pokescout price. None for Any
 * condition (Pokescout gives no price there, and Any copies can't be compared
 * like for like), for a Pristine or Black Label slab (the band can't say so),
 * and for anything that isn't a price above zero.
 */
export function referenceFrom(target: ValueTarget, price: PokescoutPrice | null | undefined): PokescoutReference | null {
    if (!price || !Number.isFinite(price.price)) return null;
    const cents = Math.round(price.price * 100);
    if (!Number.isSafeInteger(cents) || cents <= 0) return null;
    if (target.kind === "raw") {
        if (target.condition === "any") return null;
        return { band: { kind: "raw", condition: target.condition }, cents, estimated: price.estimated, salesUsed: price.salesUsed };
    }
    if (target.qualifier !== null) return null;
    return { band: { kind: "graded", grader: target.grader, grade: target.grade }, cents, estimated: price.estimated, salesUsed: price.salesUsed };
}
