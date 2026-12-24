import { assertCosts, assertTargets, AUCTION_TARGETS, type FlipTargets } from "../../../../shared/calculators/costs.ts";
import { FLIP_DEFAULTS, type FlipSettings } from "../../../../shared/calculators/market.ts";
import { flipConditions, type FlipCondition } from "../../../../shared/flips.ts";

// Goals, costs and conditions are kept on this device. Anything unreadable falls back to the defaults.
const KEY = "pokescout:flip-settings", AUCTION_KEY = "pokescout:flip-auction-goals", CONDITIONS_KEY = "pokescout:flip-conditions";

export function readSettings(): FlipSettings {
    try {
        const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<FlipSettings> | null;
        if (!saved) return FLIP_DEFAULTS;
        const settings: FlipSettings = {
            costs: { ...FLIP_DEFAULTS.costs, ...saved.costs, shipOutCents: { ...FLIP_DEFAULTS.costs.shipOutCents, ...saved.costs?.shipOutCents } },
            targets: { ...FLIP_DEFAULTS.targets, ...saved.targets },
        };
        assertCosts(settings.costs);
        assertTargets(settings.targets);
        return settings;
    } catch { return FLIP_DEFAULTS; }
}

/** Only what differs from the defaults is stored, so a corrected default still reaches everyone who left it alone. */
const changed = <T extends object>(value: T, base: T) => Object.fromEntries(Object.entries(value).filter(([key, v]) => JSON.stringify(v) !== JSON.stringify(base[key as keyof T])));
export function saveSettings(settings: FlipSettings): void {
    const costs = changed(settings.costs, FLIP_DEFAULTS.costs), targets = changed(settings.targets, FLIP_DEFAULTS.targets);
    try {
        if (!Object.keys(costs).length && !Object.keys(targets).length) localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, JSON.stringify({ costs, targets }));
    } catch { /* Storage is off: the settings last until the page closes. */ }
}

/** Auctions keep goals of their own; the costs are the same for every flip. */
export function readAuctionTargets(): FlipTargets {
    try {
        const targets: FlipTargets = { ...AUCTION_TARGETS, ...JSON.parse(localStorage.getItem(AUCTION_KEY) ?? "null") };
        assertTargets(targets);
        return targets;
    } catch { return AUCTION_TARGETS; }
}
export function saveAuctionTargets(targets: FlipTargets): void {
    const own = changed(targets, AUCTION_TARGETS);
    try {
        if (Object.keys(own).length) localStorage.setItem(AUCTION_KEY, JSON.stringify(own));
        else localStorage.removeItem(AUCTION_KEY);
    } catch { /* Storage is off: the goals last until the page closes. */ }
}

export function readConditions(): FlipCondition[] {
    try { return flipConditions(JSON.parse(localStorage.getItem(CONDITIONS_KEY) ?? "[]")); } catch { return []; }
}
export function saveConditions(conditions: readonly FlipCondition[]): void {
    try {
        if (conditions.length) localStorage.setItem(CONDITIONS_KEY, JSON.stringify(conditions));
        else localStorage.removeItem(CONDITIONS_KEY);
    } catch { /* Storage is off: the choice lasts until the page closes. */ }
}
