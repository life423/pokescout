import type { PrintingAssessment } from "../../shared/listing-review.ts";

/** Explicit synthetic visual observations; never substituted for a live photo read. */
export function originalPrinting(): PrintingAssessment {
    return { release: "original-base-set", edition: "unlimited", confidence: "high", observations: [
        { feature: "anniversary-mark", value: "absent", photoIndices: [1], evidence: "The clear complete front has no anniversary logo." },
        { feature: "expansion-symbol", value: "absent", photoIndices: [1], evidence: "The unobstructed expansion-symbol region is blank." },
        { feature: "copyright-line", value: "present", photoIndices: [1], evidence: "The copyright strip reads 1999 Wizards." },
        { feature: "edition-stamp", value: "absent", photoIndices: [1], evidence: "The clear edition-stamp region has no first-edition stamp." },
        { feature: "artwork-shadow", value: "present", photoIndices: [1], evidence: "A drop shadow is visible around the artwork frame." },
        { feature: "front-layout", value: "present", photoIndices: [1], evidence: "The complete front shows the original English Base Set layout." },
    ] };
}

export function clearStampArea(): PrintingAssessment {
    return { release: "other", edition: null, confidence: "high", observations: [
        { feature: "variant-stamp", value: "absent", photoIndices: [1], evidence: "Clear art, borders and text box without an extra stamp." },
    ] };
}
