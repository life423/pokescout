import { assertCosts, assertTargets } from "../../../../shared/calculators/costs.ts";
import { FLIP_DEFAULTS, FLIP_PICKS, type FlipConditions, type FlipPick, type FlipSettings } from "../../../../shared/calculators/market.ts";

// Goals and costs are kept on this device. Anything unreadable falls back to the defaults.
const KEY = "pokescout:flip-settings";
const PICKS = new Set<string>(FLIP_PICKS);

function asConditions(value: unknown): FlipConditions {
    if (value === "graded") return "graded";
    if (!Array.isArray(value)) return "all";
    const picks = [...new Set(value.filter((item): item is FlipPick => typeof item === "string" && PICKS.has(item)))];
    return picks.length === FLIP_PICKS.length || !picks.length ? "all" : picks;
}

export function readSettings(): FlipSettings {
    try {
        const saved = JSON.parse(localStorage.getItem(KEY) ?? "null") as Partial<FlipSettings> | null;
        if (!saved) return FLIP_DEFAULTS;
        const settings: FlipSettings = {
            costs: { ...FLIP_DEFAULTS.costs, ...saved.costs, shipOutCents: { ...FLIP_DEFAULTS.costs.shipOutCents, ...saved.costs?.shipOutCents } },
            targets: { ...FLIP_DEFAULTS.targets, ...saved.targets },
            conditions: asConditions(saved.conditions),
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
        if (!Object.keys(costs).length && !Object.keys(targets).length && settings.conditions === "all") localStorage.removeItem(KEY);
        else localStorage.setItem(KEY, JSON.stringify({ costs, targets, ...(settings.conditions !== "all" && { conditions: settings.conditions }) }));
    } catch { /* Storage is off: the settings last until the page closes. */ }
}

export function settingsDiffer(settings: FlipSettings): boolean {
    return JSON.stringify(settings) !== JSON.stringify(FLIP_DEFAULTS);
}

export function conditionLabel(conditions: FlipSettings["conditions"]): string {
    if (conditions === "all") return "All";
    if (conditions === "graded") return "Graded";
    return conditions.join(", ");
}
