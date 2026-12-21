// The answer key's winner rule: the cheapest acceptable copy wins unless a cleaner
// copy costs at most N% more per condition step. Pure and deterministic, so labels
// can be recomputed for any N without new evidence.

export const CONDITION_BANDS = ["damaged", "heavily-played", "moderately-played", "lightly-played", "near-mint", "mint"] as const;
export type ConditionBand = typeof CONDITION_BANDS[number];
export const DEFAULT_PREMIUM_PERCENT = 25;

export interface RuleCandidate {
    id: string;
    /** Human-checked condition band. Null means unknown, which never wins: missing evidence is neither mint nor damage. */
    band: ConditionBand | null;
    /** Item plus quoted shipping. Null means shipping was unquoted, which is never treated as free. */
    delivered: number | null;
    /** A confirmed veto (crease, ink, wrong printing, undeliverable). */
    prohibited?: boolean;
}

export interface WinnerRuleOptions {
    /** Allowed premium per condition step over the cheapest copy, in percent. Default 25. */
    premiumPercent?: number;
    /** Copies below this band are excluded. Default heavily-played (damaged copies never win). */
    minimumBand?: ConditionBand;
    /** Same-band copies within this many cents of the winner are acceptable ties. Default 50. */
    tieCents?: number;
    /** Same-band copies within this percent of the winner are acceptable ties. Default 2. */
    tiePercent?: number;
}

export interface WinnerRuleResult {
    winnerId: string | null;
    /** The cheapest acceptable copy every upgrade is measured against. */
    baselineId: string | null;
    ties: string[];
    /** Upgrades that met the premium limit, including the winner when it is one. */
    qualifyingUpgrades: string[];
    excluded: { id: string; reason: "prohibited" | "unknown condition" | "unquoted delivered price" | "below minimum band" }[];
    premiumPercent: number;
}

export const bandRank = (band: ConditionBand) => CONDITION_BANDS.indexOf(band);
const cents = (value: number) => Math.round(value * 100);

/** Highest delivered total (in cents) a copy `steps` bands cleaner than the baseline may cost. */
export function upgradeLimitCents(baselineDelivered: number, steps: number, premiumPercent = DEFAULT_PREMIUM_PERCENT): number {
    if (!Number.isFinite(premiumPercent) || premiumPercent < 0) throw new RangeError("The premium percent must be zero or more.");
    if (!Number.isInteger(steps) || steps < 0) throw new RangeError("Condition steps must be a whole number of zero or more.");
    // Integer arithmetic on cents: 25% of $10.00 is exactly $2.50, never $2.4999.
    return Math.floor(cents(baselineDelivered) * (100 + steps * premiumPercent) / 100 + 1e-9);
}

export function chooseWinner(candidates: readonly RuleCandidate[], options: WinnerRuleOptions = {}): WinnerRuleResult {
    const premiumPercent = options.premiumPercent ?? DEFAULT_PREMIUM_PERCENT;
    const minimumBand = options.minimumBand ?? "heavily-played";
    const tieCents = options.tieCents ?? 50, tiePercent = options.tiePercent ?? 2;
    if (!Number.isFinite(premiumPercent) || premiumPercent < 0) throw new RangeError("The premium percent must be zero or more.");
    if (!CONDITION_BANDS.includes(minimumBand)) throw new RangeError(`Unknown minimum band: ${minimumBand}`);
    if (!Number.isFinite(tieCents) || tieCents < 0 || !Number.isFinite(tiePercent) || tiePercent < 0) throw new RangeError("Tie tolerances must be zero or more.");
    const ids = new Set<string>();
    for (const candidate of candidates) {
        if (ids.has(candidate.id)) throw new RangeError(`Listing ${candidate.id} appears twice.`);
        ids.add(candidate.id);
    }

    const excluded: WinnerRuleResult["excluded"] = [];
    const eligible: (RuleCandidate & { band: ConditionBand; delivered: number })[] = [];
    for (const candidate of candidates) {
        if (candidate.prohibited) excluded.push({ id: candidate.id, reason: "prohibited" });
        else if (!candidate.band || !CONDITION_BANDS.includes(candidate.band)) excluded.push({ id: candidate.id, reason: "unknown condition" });
        else if (typeof candidate.delivered !== "number" || !Number.isFinite(candidate.delivered) || candidate.delivered <= 0) excluded.push({ id: candidate.id, reason: "unquoted delivered price" });
        else if (bandRank(candidate.band) < bandRank(minimumBand)) excluded.push({ id: candidate.id, reason: "below minimum band" });
        else eligible.push(candidate as RuleCandidate & { band: ConditionBand; delivered: number });
    }
    const empty = { winnerId: null, baselineId: null, ties: [], qualifyingUpgrades: [], excluded, premiumPercent };
    if (!eligible.length) return empty;

    // Cheapest first; at an equal total the cleaner copy, then the listing ID, so the order never depends on input order.
    const byPrice = [...eligible].sort((a, b) => cents(a.delivered) - cents(b.delivered) || bandRank(b.band) - bandRank(a.band) || a.id.localeCompare(b.id));
    const baseline = byPrice[0]!;
    // Every upgrade is measured against the cheapest copy, never chained through
    // intermediate upgrades that could walk several steps up at compounding cost.
    const qualifying = byPrice.filter(row => row !== baseline && bandRank(row.band) > bandRank(baseline.band) &&
        cents(row.delivered) <= upgradeLimitCents(baseline.delivered, bandRank(row.band) - bandRank(baseline.band), premiumPercent));
    const winner = [baseline, ...qualifying].sort((a, b) => bandRank(b.band) - bandRank(a.band) || cents(a.delivered) - cents(b.delivered) || a.id.localeCompare(b.id))[0]!;
    const tolerance = Math.max(tieCents, Math.round(cents(winner.delivered) * tiePercent / 100));
    const ties = eligible.filter(row => row !== winner && row.band === winner.band && cents(row.delivered) - cents(winner.delivered) <= tolerance &&
        // An upgrade tie must itself meet the premium limit from the baseline.
        (row.band === baseline.band || qualifying.includes(row)))
        .map(row => row.id).sort();
    return { winnerId: winner.id, baselineId: baseline.id, ties, qualifyingUpgrades: qualifying.map(row => row.id), excluded, premiumPercent };
}
