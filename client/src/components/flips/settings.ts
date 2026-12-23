import { assertCosts, assertTargets } from "../../../../shared/calculators/costs.ts";
import { FLIP_DEFAULTS, type FlipSettings } from "../../../../shared/calculators/market.ts";

// Goals and costs are kept on this device. Anything unreadable falls back to the defaults.
const KEY = "pokescout:flip-settings";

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
export function saveSettings(settings: FlipSettings): void {
    const changed = <T extends object>(value: T, base: T) => Object.fromEntries(Object.entries(value).filter(([key, v]) => JSON.stringify(v) !== JSON.stringify(base[key as keyof T])));
    const costs = changed(settings.costs, FLIP_DEFAULTS.costs), targets = changed(settings.targets, FLIP_DEFAULTS.targets);
    try {
        if (!Object.keys(costs).length && !Object.keys(targets).length) localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, JSON.stringify({ costs, targets }));
    } catch { /* Storage is off: the settings last until the page closes. */ }
}
