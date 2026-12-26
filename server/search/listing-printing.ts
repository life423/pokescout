import { plainText } from "../../shared/text.ts";
import { setKey } from "../../shared/sets.ts";
import { normalizeCardNumber } from "../../shared/card-number.ts";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { ConditionAssessment, ListingReview, PrintingAssessment } from "../../shared/listing-review.ts";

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
// Only the full raw review needs this extra observation. Keep initial checks and slab receipts stable.
const FULL_FEATURES = [...FEATURES, "variant-stamp"] as const;
export const FULL_PRINTING_SCHEMA = { ...PRINTING_SCHEMA, properties: { ...PRINTING_SCHEMA.properties,
    features: { ...PRINTING_SCHEMA.properties.features, required: FULL_FEATURES,
        properties: { ...PRINTING_SCHEMA.properties.features.properties, "variant-stamp": FEATURE_SCHEMA } },
} };
export const unknownPrinting = (): PrintingAssessment => ({ release: "unknown", edition: null, confidence: "low", observations: [] });
function featureState(value: PrintingAssessment, feature: PrintingAssessment["observations"][number]["feature"]) {
    // A clear close-up can answer a region that is obscured in another view.
    const values = [...new Set(value.observations.filter(item => item.feature === feature && item.value !== "unreadable").map(item => item.value))];
    return values.length === 1 ? values[0] : "unreadable";
}
// Evidence that names a later set's symbol (Base Set 2's "2", Jungle's flower...).
const laterSetSymbol = /\b(?:base set (?:2|ii)|base 2|set 2|jungle|fossil|team rocket|gym|neo|evolutions|legendary|pok[eé] ?ball)\b/i;
/** Readings often call two ordinary card marks an expansion symbol: the rarity
 * star beside the collector number and the type (energy) symbol beside the HP.
 * A reading that only describes one of those counts as absent. */
const cardMarkOnly = (evidence: string) => !laterSetSymbol.test(evidence) &&
    (/(?:\bstar\b|★)/i.test(evidence) || /\b(?:type|energy|grass|fire|water|lightning|psychic|fighting|colorless|leaf|hp)\b/i.test(evidence));
export function withoutCardMarks(value: PrintingAssessment): PrintingAssessment {
    if (!value.observations.some(item => item.feature === "expansion-symbol" && item.value === "present" && cardMarkOnly(item.evidence))) return value;
    return { ...value, observations: value.observations.map(item => item.feature === "expansion-symbol" && item.value === "present" && cardMarkOnly(item.evidence)
        ? { ...item, value: "absent" as const, evidence: `Card mark only, no expansion symbol: ${item.evidence}`.slice(0, 220) } : item) };
}
/** Original Base Set prints no expansion symbol at all, so a "present" reading
 * that names no later set's symbol is unsettled (unreadable), not proof of a reprint. */
function withoutUnnamedSymbol(value: PrintingAssessment): PrintingAssessment {
    return { ...value, observations: value.observations.map(item => item.feature === "expansion-symbol" && item.value === "present" &&
        (!laterSetSymbol.test(item.evidence) || baseSet2BesideOriginalNumber(item.evidence)) ? { ...item, value: "unreadable" as const } : item) };
}
function baseSet2LabelContradicted(value: PrintingAssessment): boolean {
    return value.release === "base-set-2" && value.observations.some(item => item.value === "present" &&
        (/\b\d{1,3}\s*\/\s*102\b/.test(item.evidence) || item.feature === "copyright-line" && /\b1995\s*,\s*96\s*,\s*98\s+nintendo/i.test(item.evidence)));
}
/** Base Set 2 numbers its cards out of 130. A reading that places a "Base Set 2
 * symbol" beside an x/102 number describes the original's rarity star, not a
 * reprint mark (a Venusaur 15/102 test: eBay's item specifics said Base Set 2). */
const baseSet2BesideOriginalNumber = (evidence: string) => /\b(?:base set (?:2|ii)|base 2)\b/i.test(evidence) && /\b\d{1,3}\s*\/\s*102\b/.test(evidence);
/** Any clearly visible anniversary logo wins over absence claims from other
 * views (a back photo or a cropped angle cannot hide a logo another photo shows).
 * Absence needs at least one clear front view; otherwise the logo is unreadable. */
export function anniversaryMarkState(value: PrintingAssessment): "present" | "absent" | "unreadable" {
    const marks = value.observations.filter(item => item.feature === "anniversary-mark");
    return marks.some(item => item.value === "present") ? "present" : marks.some(item => item.value === "absent") ? "absent" : "unreadable";
}
/** Celebrations (25th, 2021) and 30th Celebration (2026) reprints carry the Pikachu anniversary logo. */
export const isAnniversarySet = (normalized: string) =>
    /^(?:pokemon )?(?:30th )?celebrations?(?: classic collection)?$/.test(normalized) || normalized === "classic collection";
/** The Nintendo years in the quoted Base Set copyright line: "1995, 96, 98, 99 Nintendo" on 1st
 * Edition and Shadowless prints, "1995, 96, 98 Nintendo" (or a 1999-2000 Wizards line) on Unlimited.
 * Printed text survives sleeves and glare far better than the faint artwork shadow. */
export function copyrightPrint(value: PrintingAssessment): "early" | "unlimited" | null {
    const quotes = value.observations.filter(item => item.feature === "copyright-line" && item.value === "present").map(item => item.evidence);
    const early = quotes.some(quote => /\b98\s*,\s*99\s*,?\s*nintendo/i.test(quote));
    const late = quotes.some(quote => /\b96\s*,\s*98\s*,?\s*nintendo/i.test(quote) || /\b1999\s*[-–]\s*2000\s+wizards/i.test(quote));
    return early === late ? null : early ? "early" : "unlimited";
}
/** Every holo Machamp 8/102 came in a starter deck with the 1st Edition stamp, also those printed later with the Unlimited shadow and
 * copyright years. For it alone the stamp settles the edition. On December 25 about 150 stamped copies were left open for their years. */
export const alwaysStamped = (name: string, number: string) => plainText(name) === "machamp" && /^0*8\s*\/\s*102$/.test(number.trim());
export function observedBaseSetEdition(value: PrintingAssessment, stamped = false): PrintingAssessment["edition"] {
    const stamp = featureState(value, "edition-stamp"), shadow = featureState(value, "artwork-shadow"), print = copyrightPrint(value);
    if (stamped && stamp !== "absent") return "first-edition";
    if (stamp === "present") return print === "unlimited" ? null : "first-edition";
    // Without the 99 no 1st Edition or Shadowless card exists, so the year line alone proves Unlimited.
    if (print === "unlimited") return shadow === "absent" ? null : "unlimited";
    if (stamp !== "absent") return null;
    if (print === "early") return shadow === "present" ? null : "shadowless";
    return shadow === "present" ? "unlimited" : shadow === "absent" ? "shadowless" : null;
}

/** A faint or apparently missing frame shadow cannot contradict the Unlimited
 * copyright line. A legible stamp or a slab label remains independent evidence. */
export function rawBaseSetEdition(value: PrintingAssessment): PrintingAssessment {
    if (value.release !== "original-base-set" || featureState(value, "edition-stamp") !== "absent" ||
        featureState(value, "artwork-shadow") !== "absent") return value;
    const print = copyrightPrint(value);
    const shadows = value.observations.filter(item => item.feature === "artwork-shadow" && item.value === "absent");
    const obscured = shadows.every(item => /\b(?:glare|obscured|unclear|not visible|not seen|cannot see|no .{0,24}shadow visible)\b/i.test(item.evidence));
    if (print === "early" || !print && value.confidence === "high" && !obscured || value.edition === "first-edition") return value;
    return { ...value, edition: print, observations: value.observations.map(item => shadows.includes(item) ? { ...item, value: "unreadable" } : item) };
}
/** The reading calls the copy Shadowless and sees neither stamp nor shadow, but its copyright years are missing or say Unlimited.
 * One dropped "99" makes that difference, so the years need a sharper reading before either name is trusted. */
export const shadowlessYearsOpen = (value: PrintingAssessment | undefined): boolean => value?.release === "original-base-set" && value.edition === "shadowless" &&
    featureState(value, "edition-stamp") === "absent" && featureState(value, "artwork-shadow") === "absent" && copyrightPrint(value) !== "early";
const object = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
export function validatePrintingAssessment(input: unknown, photoCount: number): PrintingAssessment | null {
    if (!object(input) || Object.keys(input).length !== 4 || !RELEASES.includes(input.release as any) ||
        ![null, "first-edition", "shadowless", "unlimited"].includes(input.edition as any) || !["high", "medium", "low"].includes(input.confidence as any)) return null;
    let observations: unknown[];
    if (Object.hasOwn(input, "features")) {
        const features = object(input.features) && Object.hasOwn(input.features, "variant-stamp") ? FULL_FEATURES : FEATURES;
        if (!object(input.features) || Object.keys(input.features).length !== features.length || !features.every(feature => Object.hasOwn(input.features as object, feature))) return null;
        observations = features.map(feature => {
            const value = (input.features as Record<string, unknown>)[feature];
            return object(value) && Object.keys(value).length === 3 ? { feature, ...value } : null;
        });
    } else {
        // Retain previously accepted v4 evidence for offline reconciliation.
        // Missing legacy features remain missing; they cannot satisfy the gate.
        if (!Array.isArray(input.observations) || input.observations.length > 12) return null;
        observations = input.observations;
    }
    // Shadow distinguishes Base Set printings. Off that set, an uncited
    // unreadable shadow contributes no evidence. Never infer its absence.
    if (Object.hasOwn(input, "features") && input.release === "other")
        observations = observations.filter(item => !(object(item) && item.feature === "artwork-shadow" &&
            item.value === "unreadable" && Array.isArray(item.photoIndices) && !item.photoIndices.length &&
            typeof item.evidence === "string" && item.evidence.trim() && item.evidence.length <= 220 &&
            !/[\u0000-\u001f]/.test(item.evidence)));
    for (const item of observations) {
        if (!object(item) || Object.keys(item).length !== 4 || !FULL_FEATURES.includes(item.feature as any) || !["present", "absent", "unreadable"].includes(item.value as any) ||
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

const NINTENDO_YEARS = /\b1995\s*,\s*96\s*,\s*98(?:\s*,\s*99)?\s*,?\s+nintendo\b/i;
/** A reading that quotes both halves of the vintage copyright line and finds no later mark describes the original
 * release, even when it leaves the release name open. Every printing rule still has to pass afterwards. */
export function namedOriginal(value: PrintingAssessment): PrintingAssessment {
    if (value.release !== "unknown" || value.confidence === "low") return value;
    const marks = withoutUnnamedSymbol(withoutCardMarks(value)), state = (feature: PrintingAssessment["observations"][number]["feature"]) => featureState(marks, feature);
    const quoted = value.observations.some(item => item.feature === "copyright-line" && item.value === "present" && NINTENDO_YEARS.test(item.evidence) &&
        /\b1999\s+wizards\b/i.test(item.evidence) && !/\b20(?:0[1-9]|[1-9]\d)\b/.test(item.evidence));
    return quoted && state("front-layout") === "present" && state("anniversary-mark") === "absent" && state("expansion-symbol") === "absent"
        ? { ...value, release: "original-base-set", edition: value.edition ?? observedBaseSetEdition(marks) } : value;
}

/** A seller's 1999/Base Set claim is not visual evidence of the release. */
/** slabEvidence: "label" when the holder's own label names original Base Set
 * ("1999 POKEMON GAME" or "Base Set") on the photographed copy, "front" when a
 * clear front corroborates a matching slab, false otherwise. */
export type SlabPrintingEvidence = false | "front" | "label";
export function baseSetPrintingGate(reading: PrintingAssessment | undefined, requestedEdition: string, slabEvidence: SlabPrintingEvidence = false, catalogFront = false, numberedFront = false, stamped = false): { supported: boolean; conflict: boolean; reasons: string[] } {
    const value = reading ? withoutUnnamedSymbol(withoutCardMarks(reading)) : unknownPrinting();
    const state = (feature: PrintingAssessment["observations"][number]["feature"]) => featureState(value, feature);
    const reprint = ["celebrations", "base-set-2", "evolutions", "other"].includes(value.release);
    // A positive incompatible mark overrides a contradictory "original" label. A
    // Base Set 2 label is itself contradicted by an x/102 number or the original's
    // copyright years (Base Set 2 is numbered out of 130 and adds 99 to the Nintendo
    // years); such a copy stays unsettled for the full photo check instead.
    const conflict = reprint && !baseSet2LabelContradicted(value) && value.observations.some(item => item.value === "present") ||
        value.observations.some(item => ["anniversary-mark", "expansion-symbol"].includes(item.feature) && item.value === "present");
    if (conflict) return { supported: false, conflict: true, reasons: ["The seller photos show a different release from the original Base Set card."] };
    const copyright = value.observations.filter(item => item.feature === "copyright-line" && item.value === "present");
    // A corroborated slab plus the complete Unlimited Nintendo years, shadow and stamp
    // check can corroborate an original when only the first copyright line was read.
    const corroborated = slabEvidence && value.confidence === "high" && copyrightPrint(value) === "unlimited" &&
        copyright.some(item => /\b1995\s*,\s*96\s*,\s*98\s*,?\s*nintendo/i.test(item.evidence)) &&
        state("artwork-shadow") === "present" && state("edition-stamp") === "absent";
    const modernCopyright = copyright.some(item => /\b20(?:0[1-9]|[1-9]\d)\b/.test(item.evidence));
    // The card's full English front also identifies this numbered release
    // when only the Nintendo half of the vintage copyright is legible.
    // The same line's Nintendo years are enough beside a photographed x/102 number.
    const nintendo = catalogFront && copyright.some(item => /\b(?:1995\s*,\s*96\s*,\s*98(?:\s*,\s*99)?|1999)\s+nintendo\b/i.test(item.evidence)) ||
        numberedFront && copyright.some(item => NINTENDO_YEARS.test(item.evidence));
    // The grader's label naming the original release is positive evidence. With it, a
    // feature the photos could not read is unsure, not a rejection: only a visible
    // reprint mark (above) or a modern copyright rules the copy out.
    const labelled = slabEvidence === "label" && !reprint && state("front-layout") !== "absent" && state("copyright-line") !== "absent" && !modernCopyright;
    const original = labelled || value.release === "original-base-set" && value.confidence !== "low" && state("front-layout") === "present" && state("copyright-line") === "present" &&
        state("anniversary-mark") === "absent" && state("expansion-symbol") === "absent" &&
        (corroborated || nintendo || copyright.some(item => /\bwizards\b/i.test(item.evidence))) && !modernCopyright;
    if (!original) return { supported: false, conflict: false, reasons: ["The photos do not yet establish the original Base Set release."] };
    const observedEdition = observedBaseSetEdition(value, stamped);
    if (!observedEdition || !(stamped && observedEdition === "first-edition") && value.edition && value.edition !== observedEdition)
        return { supported: false, conflict: false, reasons: ["The photos do not yet establish which Base Set edition is offered."] };
    if (requestedEdition === "any") return { supported: true, conflict: false, reasons: [] };
    // A different edition rules the copy out only on a clear printed tell (the stamp or the
    // copyright years). The faint artwork shadow alone, often hidden by sleeves and glare, only holds it back.
    if (observedEdition !== requestedEdition) return observedEdition === "first-edition" || copyrightPrint(value)
        ? { supported: false, conflict: true, reasons: ["The visible edition does not match the selected Base Set printing."] }
        : { supported: false, conflict: false, reasons: ["Only the artwork shadow suggests a different Base Set edition; the photos do not settle it."] };
    return { supported: true, conflict: false, reasons: [] };
}

/** The set total each lookalike release prints after its card numbers. Celebrations keeps the originals' numbers. */
const RELEASE_TOTALS: Partial<Record<PrintingAssessment["release"], number>> = { "original-base-set": 102, "base-set-2": 130, evolutions: 108 };
/** Known lookalike releases must be checked in both directions. Their shared
 * name/artwork/collector number cannot let an original pass a reprint request. */
export function printingGateForSet(reading: PrintingAssessment | undefined, requestedSet: string, requestedEdition: string, slabEvidence: SlabPrintingEvidence = false, catalogFront = false, numberedFront = false, printedTotal: number | null = null, stamped = false): ReturnType<typeof baseSetPrintingGate> | null {
    const normalized = plainText(requestedSet);
    if (!normalized) return null;
    // The 25th (Celebrations, 2021) and 30th (30th Celebration, 2026) Classic Collections
    // reprinted classic cards with the same art and number. Any Pikachu anniversary logo,
    // in any photo, rules the copy out for every card other than an anniversary one.
    const anniversary = isAnniversarySet(normalized);
    const mark = reading ? anniversaryMarkState(reading) : null;
    if (!anniversary && mark === "present")
        return { supported: false, conflict: true, reasons: ["The seller photos show a Pikachu anniversary logo, so this is a Celebrations reprint, not the selected card."] };
    // Only a complete lack of any usable front view leaves the logo unresolved;
    // ordinary imperfect photos still answer it.
    if (!anniversary && reading?.observations.some(item => item.feature === "anniversary-mark") && mark === "unreadable")
        return { supported: false, conflict: false, reasons: ["No seller photo shows the card front clearly enough to rule out an anniversary reprint."] };
    if (["base", "base set"].includes(normalized)) return baseSetPrintingGate(reading, requestedEdition, slabEvidence, catalogFront, numberedFront, stamped);
    const expected = anniversary ? "celebrations"
        : /^(?:base set 2|base 2)$/.test(normalized) ? "base-set-2"
        : /^(?:xy )?evolutions$/.test(normalized) ? "evolutions" : null;
    const value = reading ? withoutCardMarks(reading) : unknownPrinting();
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
    // "Expedition Base Set" and "Base Set" get mixed up, but a card numbered out of 165 is in neither lookalike.
    if (observed && observed !== expected && printedTotal !== null && RELEASE_TOTALS[observed] !== undefined && RELEASE_TOTALS[observed] !== printedTotal) observed = null;
    if (observed && observed !== expected) return { supported: false, conflict: true,
        reasons: ["The seller photos show a different release from the selected card."] };
    if (!expected) return null;
    return observed === expected ? { supported: true, conflict: false, reasons: [] }
        : { supported: false, conflict: false, reasons: ["The photos do not yet establish the selected reprint release."] };
}

/** English sets whose every card has the e-Reader logo, a dark swirling "e" in its lower-left corner. */
const READER_SETS = new Set(["Expedition", "Expedition Base Set", "Aquapolis", "Skyridge", "Ruby & Sapphire", "Sandstorm", "Dragon", "Team Magma vs Team Aqua"].map(setKey));
const EVENT_WORDS = /\b(?:staff|winner|pre-?release|league|promo\w*|championships?|worlds?|finalist|signature|pok[eé]mon day|top \d+|20\d\d|edition)\b/i;
/** The e-Reader logo gets read as an added stamp or even as the Pikachu anniversary logo. In its own corner of a card from one of these
 * sets, a mark that names no event or anniversary is that logo. An anniversary reprint shows a later copyright year, so without a year from the original card an anniversary logo stays unsettled. */
export function withoutReaderLogo(value: PrintingAssessment, set: string): PrintingAssessment {
    if (!READER_SETS.has(setKey(set)) || value.observations.some(item => item.feature === "copyright-line" && item.value === "present" && /\b20(?:0[5-9]|[1-9]\d)\b/.test(item.evidence))) return value;
    const logo = ({ feature, value: state, evidence }: PrintingAssessment["observations"][number]) => state === "present" && !EVENT_WORDS.test(evidence) &&
        (feature === "variant-stamp" && (/\be-?reader\b/i.test(evidence) || /\b(?:(?:lower|bottom)[- ]left|blue[- ](?:and[- ])?gold)\b/i.test(evidence) && /\b(?:emblem|logo|swirl\w*|symbol|mark|stamp|icon|seal)\b/i.test(evidence)) ||
            feature === "anniversary-mark" && /\b(?:lower|bottom)[- ]left\b/i.test(evidence) && !/\b(?:25|30)(?:th)?\b/.test(evidence));
    if (!value.observations.some(logo)) return value;
    const original = value.observations.some(item => item.feature === "copyright-line" && item.value === "present" && /\b200[2-4]\b/.test(item.evidence));
    const observations = value.observations.map(item => logo(item) ? { ...item, value: item.feature === "variant-stamp" || original ? "absent" as const : "unreadable" as const, evidence: `Likely the e-Reader logo printed on every copy: ${item.evidence}`.slice(0, 220) } : item);
    return { ...value, observations, ...(value.release === "celebrations" && !observations.some(item => item.feature === "anniversary-mark" && item.value === "present") && { release: "other" as const }) };
}

const LOGO_SHAPE = /\b(?:oval|loop\w*|swirl\w*|emblem|logo|symbol|circular|curl\w*|oblong|curved)\b/i;
/** A photo check that lists the e-Reader logo as a flaw, such as "prominent dark oval/loop marking at lower-left border", graded the card too low. */
export const blamesReaderLogo = ({ findings }: Pick<ConditionAssessment, "findings">, set: string) => READER_SETS.has(setKey(set)) &&
    findings.some(({ severity, detail }) => (severity === "moderate" || severity === "major") &&
        detail.split(/[.;]|\band\b/i).some(part => /\b(?:lower|bottom)[- ]left\b/i.test(part) && LOGO_SHAPE.test(part)));

/** Arcanine H2/H32 and Houndoom H11/H32 are in both Aquapolis and Skyridge, with other artwork. Only the small print tells the
 * two sets apart: its last year is 2002 on Aquapolis cards and 2003 on Skyridge ones. The seller's word for the set proves nothing. */
export function twinHoloGate(reading: PrintingAssessment | undefined, name: string, number: string, requestedSet: string): ReturnType<typeof printingGateForSet> {
    const set = plainText(requestedSet), printed = normalizeCardNumber(number);
    if (!["aquapolis", "skyridge"].includes(set) || printed?.numberPrefix !== "H" || !["arcanine 2", "houndoom 11"].includes(`${plainText(name)} ${printed.number}`)) return null;
    const lines = reading?.observations.filter(item => item.feature === "copyright-line" && item.value === "present").map(item => item.evidence) ?? [];
    const seen = lines.some(line => /\b2003\b/.test(line)) ? "skyridge" : lines.some(line => /\b2002\b/.test(line)) ? "aquapolis" : null;
    if (seen === null) return { supported: false, conflict: false, reasons: ["The same card number is in Aquapolis and Skyridge, and the photos do not show the copyright year that tells them apart."] };
    return seen === set ? { supported: true, conflict: false, reasons: [] } : { supported: false, conflict: true, reasons: ["The copyright year in the photos belongs to the other set with this card number."] };
}

/** Keep opposing stamp readings separate so a conflict cannot become a pick. */
export function editionStamps(assessment: PrintingAssessment | undefined, photos: ListingReview["photos"]) {
    return (assessment?.observations ?? []).flatMap(item => {
        if (item.feature !== "edition-stamp" || item.value === "unreadable") return [];
        const value = item.value === "present" ? "first-edition" as const : "unlimited" as const;
        return item.photoIndices.filter(index => photos.some(photo => photo.index === index))
            .map(photoIndex => ({ value, photoIndex, evidence: item.evidence }));
    });
}

export function photographedEdition(review: ListingReview): Exclude<CardSearchRequest["edition"], "any" | undefined> | null {
    const fact = review.resolvedIdentity?.find(value => value.field === "edition" && value.source === "photo" && value.photoIndices.length > 0 &&
        value.photoIndices.every(index => review.photos.some(photo => photo.index === index)));
    const assessment = review.printingAssessment;
    const visual = review.printingStatus === "supported" && assessment?.confidence !== "low" && assessment?.observations.some(observation =>
        observation.photoIndices.some(index => review.photos.some(photo => photo.index === index))) ? assessment.edition : null;
    // Outside the sets with a dedicated printing check, a clearly photographed edition stamp
    // (present or absent) is the edition; an unreadable stamp leaves it unknown.
    const stamps = review.printingStatus === "not-required" ? editionStamps(assessment, review.photos) : [];
    const value = fact?.value.toLowerCase().replace(/\s+/g, "-").replace(/^1st-/, "first-") ?? visual ?? stamps[0]?.value;
    if (stamps.some(stamp => stamp.value !== value)) return null;
    return value === "first-edition" || value === "unlimited" || value === "shadowless" ? value : null;
}
