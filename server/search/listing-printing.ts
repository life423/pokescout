import type { PrintingAssessment } from "../../shared/listing-review.ts";

const RELEASES = ["original-base-set", "celebrations", "base-set-2", "evolutions", "other", "unknown"] as const;
const FEATURES = ["anniversary-mark", "expansion-symbol", "copyright-line", "edition-stamp", "artwork-shadow", "front-layout"] as const;
const FEATURE_SCHEMA = { type: "object", additionalProperties: false, required: ["value", "photoIndices", "evidence"], properties: {
    value: { type: "string", enum: ["present", "absent", "unreadable"] },
    photoIndices: { type: "array", items: { type: "integer" } }, evidence: { type: "string" },
} };
export const PRINTING_SCHEMA = { type: "object", additionalProperties: false,
    required: ["release", "edition", "confidence", "features"], properties: {
        release: { type: "string", enum: RELEASES }, edition: { type: ["string", "null"], enum: ["first-edition", "shadowless", "unlimited", null] },
        confidence: { type: "string", enum: ["high", "medium", "low"] },
        features: { type: "object", additionalProperties: false, required: FEATURES,
            properties: Object.fromEntries(FEATURES.map(feature => [feature, FEATURE_SCHEMA])) },
    } };
export const unknownPrinting = (): PrintingAssessment => ({ release: "unknown", edition: null, confidence: "low", observations: [] });
function featureState(value: PrintingAssessment, feature: PrintingAssessment["observations"][number]["feature"]) {
    // A clear close-up can answer a region that is obscured in another view.
    const values = [...new Set(value.observations.filter(item => item.feature === feature && item.value !== "unreadable").map(item => item.value))];
    return values.length === 1 ? values[0] : "unreadable";
}
export function observedBaseSetEdition(value: PrintingAssessment): PrintingAssessment["edition"] {
    const stamp = featureState(value, "edition-stamp"), shadow = featureState(value, "artwork-shadow");
    return stamp === "present" ? "first-edition" : stamp === "absent" && shadow === "present" ? "unlimited" :
        stamp === "absent" && shadow === "absent" ? "shadowless" : null;
}
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
export function validatePrintingAssessment(input: unknown, photoCount: number): PrintingAssessment | null {
    if (!object(input) || Object.keys(input).length !== 4 || !RELEASES.includes(input.release as any) ||
        ![null, "first-edition", "shadowless", "unlimited"].includes(input.edition as any) || !["high", "medium", "low"].includes(input.confidence as any)) return null;
    let observations: unknown[];
    if (Object.hasOwn(input, "features")) {
        if (!object(input.features) || Object.keys(input.features).length !== FEATURES.length || !FEATURES.every(feature => Object.hasOwn(input.features as object, feature))) return null;
        observations = FEATURES.map(feature => {
            const value = (input.features as Record<string, unknown>)[feature];
            return object(value) && Object.keys(value).length === 3 ? { feature, ...value } : null;
        });
    } else {
        // Retain previously accepted v4 evidence for offline reconciliation.
        // Missing legacy features remain missing; they cannot satisfy the gate.
        if (!Array.isArray(input.observations) || input.observations.length > 12) return null;
        observations = input.observations;
    }
    for (const item of observations) {
        if (!object(item) || Object.keys(item).length !== 4 || !FEATURES.includes(item.feature as any) || !["present", "absent", "unreadable"].includes(item.value as any) ||
            typeof item.evidence !== "string" || !item.evidence.trim() || item.evidence.length > 220 || /[\u0000-\u001f]/.test(item.evidence) ||
            !Array.isArray(item.photoIndices) || !item.photoIndices.length || item.photoIndices.length > photoCount ||
            new Set(item.photoIndices).size !== item.photoIndices.length || item.photoIndices.some(index => !Number.isInteger(index) || index < 1 || index > photoCount)) return null;
    }
    const value: PrintingAssessment = { release: input.release as PrintingAssessment["release"], edition: input.edition as PrintingAssessment["edition"],
        confidence: input.confidence as PrintingAssessment["confidence"], observations: observations as PrintingAssessment["observations"] };
    // The visual stamp/shadow rule can name the edition without inventing any
    // missing feature. Preserve an explicitly contradictory label for review.
    return value.release === "original-base-set" && value.edition === null ? { ...value, edition: observedBaseSetEdition(value) } : value;
}

/** A seller's 1999/Base Set claim is not visual evidence of the release. */
export function baseSetPrintingGate(reading: PrintingAssessment | undefined, requestedEdition: string): { supported: boolean; conflict: boolean; reasons: string[] } {
    const value = reading ?? unknownPrinting();
    const state = (feature: PrintingAssessment["observations"][number]["feature"]) => featureState(value, feature);
    const reprint = ["celebrations", "base-set-2", "evolutions", "other"].includes(value.release);
    // A positive incompatible mark overrides a contradictory "original" label.
    const conflict = reprint && value.observations.some(item => item.value === "present") ||
        value.observations.some(item => ["anniversary-mark", "expansion-symbol"].includes(item.feature) && item.value === "present");
    if (conflict) return { supported: false, conflict: true, reasons: ["The seller photos show a different release from the original Base Set card."] };
    const copyright = value.observations.filter(item => item.feature === "copyright-line" && item.value === "present");
    const original = value.release === "original-base-set" && value.confidence !== "low" && state("front-layout") === "present" && state("copyright-line") === "present" &&
        state("anniversary-mark") === "absent" && state("expansion-symbol") === "absent" &&
        copyright.some(item => /\bwizards\b/i.test(item.evidence)) && !copyright.some(item => /\b20(?:0[1-9]|[1-9]\d)\b/.test(item.evidence));
    if (!original) return { supported: false, conflict: false, reasons: ["The photos do not yet establish the original Base Set release."] };
    const observedEdition = observedBaseSetEdition(value);
    if (!observedEdition || value.edition && value.edition !== observedEdition)
        return { supported: false, conflict: false, reasons: ["The photos do not yet establish which Base Set edition is offered."] };
    if (requestedEdition === "any") return { supported: true, conflict: false, reasons: [] };
    if (observedEdition !== requestedEdition)
        return { supported: false, conflict: true, reasons: ["The visible edition does not match the selected Base Set printing."] };
    return { supported: true, conflict: false, reasons: [] };
}

/** Known lookalike releases must be checked in both directions. Their shared
 * name/artwork/collector number cannot let an original pass a reprint request. */
export function printingGateForSet(reading: PrintingAssessment | undefined, requestedSet: string, requestedEdition: string): ReturnType<typeof baseSetPrintingGate> | null {
    const normalized = requestedSet.normalize("NFKD").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    if (!normalized) return null;
    // Celebrations: Classic Collection reprinted cards from many classic sets (Base Set, Neo,
    // Gym and more) with the same art and number. Its Pikachu 25th anniversary logo is the tell:
    // clearly visible, it rules the copy out for any card other than a Celebrations one.
    if (!/^(?:pokemon )?celebrations(?: classic collection)?$/.test(normalized) && featureState(reading ?? unknownPrinting(), "anniversary-mark") === "present")
        return { supported: false, conflict: true, reasons: ["The seller photos show the 25th anniversary logo of the Celebrations reprint, not the selected card."] };
    if (["base", "base set"].includes(normalized)) return baseSetPrintingGate(reading, requestedEdition);
    const expected = /^(?:pokemon )?celebrations(?: classic collection)?$/.test(normalized) ? "celebrations"
        : /^(?:base set 2|base 2)$/.test(normalized) ? "base-set-2"
        : /^(?:xy )?evolutions$/.test(normalized) ? "evolutions" : null;
    const value = reading ?? unknownPrinting();
    // A clear, fully inspected anniversary region can rule out Celebrations
    // even when the original card belongs to a set outside this release enum.
    // This lets shared-number originals remain distinct from their reprints.
    if (expected === "celebrations" && value.confidence !== "low" && featureState(value, "front-layout") === "present" && featureState(value, "anniversary-mark") === "absent")
        return { supported: false, conflict: true, reasons: ["The clear seller photos do not show the anniversary mark required for the selected Celebrations release."] };
    let observed: PrintingAssessment["release"] | null = null;
    if (baseSetPrintingGate(value, "any").supported) observed = "original-base-set";
    else if (value.confidence !== "low" && featureState(value, "front-layout") === "present") {
        if (value.release === "celebrations" && featureState(value, "anniversary-mark") === "present") observed = "celebrations";
        else if (["base-set-2", "evolutions"].includes(value.release) && featureState(value, "expansion-symbol") === "present") observed = value.release;
    }
    if (observed && observed !== expected) return { supported: false, conflict: true,
        reasons: ["The seller photos show a different release from the selected card."] };
    if (!expected) return null;
    return observed === expected ? { supported: true, conflict: false, reasons: [] }
        : { supported: false, conflict: false, reasons: ["The photos do not yet establish the selected reprint release."] };
}
