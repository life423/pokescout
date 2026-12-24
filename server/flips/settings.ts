import { assertCosts, assertTargets, type FlipCosts, type FlipTargets } from "../../shared/calculators/costs.ts";
import { FLIP_DEFAULTS, FLIP_PICKS, type FlipConditions, type FlipPick, type FlipSettings } from "../../shared/calculators/market.ts";

const PICKS = new Set<string>(FLIP_PICKS);

function asCosts(value: unknown): FlipCosts {
    if (!value || typeof value !== "object") return FLIP_DEFAULTS.costs;
    const costs = { ...FLIP_DEFAULTS.costs, ...value as Partial<FlipCosts>, shipOutCents: { ...FLIP_DEFAULTS.costs.shipOutCents, ...(value as FlipCosts).shipOutCents } };
    assertCosts(costs);
    return costs;
}
function asTargets(value: unknown): FlipTargets {
    if (!value || typeof value !== "object") return FLIP_DEFAULTS.targets;
    const targets = { ...FLIP_DEFAULTS.targets, ...value as Partial<FlipTargets> };
    assertTargets(targets);
    return targets;
}
function asConditions(value: unknown): FlipConditions {
    if (value === undefined || value === "all") return "all";
    if (value === "graded") return "graded";
    if (!Array.isArray(value) || !value.length) return "all";
    const picks = [...new Set(value.filter((item): item is FlipPick => typeof item === "string" && PICKS.has(item)))];
    return picks.length === FLIP_PICKS.length ? "all" : picks.length ? picks : "all";
}

/** Goals, costs and conditions from the page, or the defaults when a field is missing. */
export function parseFlipSettings(body: unknown): FlipSettings {
    const raw = body && typeof body === "object" ? body as { costs?: unknown; targets?: unknown; conditions?: unknown; settings?: unknown } : {};
    const source = raw.settings && typeof raw.settings === "object" ? raw.settings as typeof raw : raw;
    try {
        return { costs: asCosts(source.costs), targets: asTargets(source.targets), conditions: asConditions(source.conditions) };
    } catch {
        return FLIP_DEFAULTS;
    }
}

export function settingsKey(settings: FlipSettings): string {
    return JSON.stringify({ costs: settings.costs, targets: settings.targets, conditions: settings.conditions });
}
