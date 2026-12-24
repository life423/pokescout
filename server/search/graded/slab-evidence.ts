import type { IdentityField, ListingReview } from "../../../shared/listing-review.ts";
import type { CardSearchRequest } from "../../../shared/card-search.ts";
import { compareCardNumbers, normalizeCardNumber } from "../../../shared/card-number.ts";
import { isTwoEditionSet } from "../../../shared/catalog-photo.ts";
import { catalogSetName, observedSetName } from "../../../shared/sets.ts";
import { plainText as norm } from "../../../shared/text.ts";
import type { Extraction } from "../listing-review.ts";
import { copyrightPrint } from "../listing-printing.ts";
import { normalizeObservedEdition } from "../catalog/observed-catalog.ts";
import { normalizedValue, normalizeObservedFinish, same } from "../identity-values.ts";
import type { LabelView } from "./certificate.ts";
import { labelEdition, labelGradeNumber, labelRelease, psaBaseSetLabel, readLabelText } from "./label-read.ts";

// What a slab label reading adds to the photo evidence: normalized label
// spellings, the transcript's own readings, and whether one holder shows the
// full original Base Set identity with the requested grade.

// Index is the printed English Base Set holo number (TCGdex set base1).
// These are fixed catalog facts, never estimates from the requested finish.
const baseHolos = ["", "alakazam", "blastoise", "chansey", "charizard", "clefairy", "gyarados", "hitmonchan",
    "machamp", "magneton", "mewtwo", "nidoking", "ninetales", "poliwrath", "raichu", "venusaur", "zapdos"];

function knownBaseHolo(criteria: Required<CardSearchRequest>) {
    const number = normalizeCardNumber(criteria.number);
    return normalizedValue("set", criteria.set) === "base set" && number?.total === 102 && !!number.number &&
        !number.numberPrefix && !number.totalPrefix && baseHolos[number.number] === norm(criteria.name);
}

// Base Set also has Shadowless. A blank edition line or bare stamp check
// cannot distinguish that printing from Unlimited.
export const twoPrintings = (set: string) => isTwoEditionSet(set) && !/^base(?: set)?$/.test(isTwoEditionSet.key(set));

/** PSA prints Team Rocket as "POKEMON ROCKET". */
const labelNamesSet = (text: string, set: string) => text.includes(isTwoEditionSet.key(set)) ||
    isTwoEditionSet.key(set) === "team rocket" && /\bpokemon rocket\b/.test(text);

/** The label reading as the reconciler sees it: recognized label spellings
 * normalized (a qualifier never becomes a plain grade), then the transcript's
 * own grader, grade, release, finish and edition added as photo readings. */
export function prepareSlabReading(reading: Extraction, views: LabelView[]): Extraction {
    // A blank edition line is recorded on the label view; as an "edition" value it is not an edition.
    reading = { ...reading, observations: reading.observations.filter(item => !(item.field === "edition" && item.source === "photo" &&
        !normalizeObservedEdition(item.value) && /\b(?:no|none|blank|empty|without)\b/i.test(item.value))) };
    for (const item of reading.observations) {
        if (item.source !== "photo") continue;
        if (item.field === "grader" && /^(?:psa|cgc|bgs(?: beckett)?|professional sports authenticator|certified guaranty company|beckett(?: grading services)?)$/.test(norm(item.value)))
            item.value = normalizedValue("grader", item.value).toUpperCase();
        // PSA prints the finish onto the name: "DARK RAICHU-HOLO".
        if (item.field === "name") item.value = item.value.replace(/\s*[-\u2013\u2014]\s*(?:(?:reverse|rev\.?)\s+)?holo(?:foil)?$/i, "");
        if (item.field === "set") item.value = catalogSetName(observedSetName(item.value));
        if (item.field === "set" && /^(?:1999 )?(?:pokemon )?(?:english )?base(?: set)?(?: 1999)?$/.test(norm(item.value)) &&
            views.some(v => v.photoIndex === item.photoIndex && labelRelease(v.text) === "Base Set")) item.value = "Base Set";
        // A label's grade line ("MINT 9", "GEM MT 10") is the grade; a qualifier never matches.
        if (item.field === "grade") item.value = labelGradeNumber(item.value) ?? item.value;
        if (item.field === "finish") item.value = normalizeObservedFinish(item.value) ?? item.value;
    }
    return withSlabTranscript(reading, views);
}

function withSlabTranscript(reading: Extraction, views: LabelView[]): Extraction {
    if (!views.length) return reading;
    const observations = [...reading.observations];
    for (const view of views) {
        const quote = (field: IdentityField, value: string) => observations.push({
            field, value, photoIndex: view.photoIndex, source: "photo", evidence: view.text.slice(0, 220),
        });
        const { grader, grade, main } = readLabelText(view.text);
        if (main && grader && grade) {
            quote("grader", grader);
            quote("grade", grade);
        }
        const text = norm(view.text);
        const release = labelRelease(view.text);
        if (release) quote("set", release);
        const finish = normalizeObservedFinish(text);
        if (finish) quote("finish", finish);
        const number = view.text.match(/#\s*(\d{1,4}[a-z]?)\b/i)?.[1];
        if (number && reading.observations.some(item => item.field === "number" && item.source === "photo" &&
            compareCardNumbers(number, item.value) === false)) quote("number", number);
        const edition = labelEdition(view.text);
        if (edition) quote("edition", edition);
        else if (view.editionLine === "blank") {
            // Only a fully visible PSA front can positively establish an empty
            // third line. A partial or older transcript has no such evidence.
            const field = (key: IdentityField) => reading.observations.find(item =>
                item.source === "photo" && item.photoIndex === view.photoIndex && item.field === key)?.value;
            const set = field("set"), name = field("name");
            if (field("grader") === "PSA" && field("grade") && field("language")?.toLowerCase() === "english" &&
                set && twoPrintings(set) && labelNamesSet(text, set) && name && text.includes(norm(name)) &&
                compareCardNumbers(number, field("number")) === true && main && grade === field("grade")) {
                observations.push({ field: "edition", value: "unlimited", source: "photo", photoIndex: view.photoIndex,
                    evidence: "The complete PSA label shows a blank edition line below the card name." });
            }
        }
    }
    return { ...reading, observations };
}

// Require the full English card identity and the grade together on one photo.
export function baseSlabEvidence(reading: Extraction, criteria: Required<CardSearchRequest>, photos: ListingReview["photos"], views: LabelView[]) {
    const number = normalizeCardNumber(criteria.number);
    if (criteria.grader === "raw" || number?.total !== 102 || !number.number || number.numberPrefix || number.totalPrefix) return null;
    const catalogHolo = knownBaseHolo(criteria);
    if (views.some(label => {
        const release = labelRelease(label.text);
        return release && release !== "Base Set" && release !== "1999 Pokemon Game";
    })) return null;
    // Photos showing the same label transcript (and certificate, when read) show one
    // holder. Sellers often photograph the label and the card number separately.
    const holder = (index: number) => {
        const own = views.find(label => label.photoIndex === index && label.text.trim());
        return new Set(own ? views.filter(label => norm(label.text) === norm(own.text) &&
            (!label.certificate || !own.certificate || label.certificate === own.certificate)).map(label => label.photoIndex) : [index]);
    };
    for (const { index } of photos) {
        const group = holder(index);
        const view = reading.observations.filter(item => item.source === "photo" && group.has(item.photoIndex!));
        const shows = (field: IdentityField, value: string) => view.some(item => item.field === field && same(field, item.value, value));
        if (!shows("grader", criteria.grader) || !shows("grade", criteria.grade) || !shows("language", "English") ||
            !shows("name", criteria.name) || !shows("number", criteria.number)) continue;
        const gameLabel = criteria.grader === "PSA" && view.some(item => item.field === "set" && psaBaseSetLabel(item.value) &&
            norm(item.evidence).includes("1999 pokemon game"));
        const baseLabel = views.some(label => group.has(label.photoIndex) && labelRelease(label.text) === "Base Set");
        // A partial label naming only the grade does not disprove the release.
        // Legacy receipts predate labelViews. Keep their stricter visibility guard.
        const front = reading.printingAssessment;
        const partialLabel = views.some(label => group.has(label.photoIndex) && readLabelText(label.text).grade === criteria.grade);
        const clearFront = (views.length ? partialLabel : !reading.unreadableFields?.includes("set")) && catalogHolo &&
            front?.release === "original-base-set" && front.confidence === "high" && copyrightPrint(front) &&
            ["front-layout", "edition-stamp", "artwork-shadow", "copyright-line", "expansion-symbol", "anniversary-mark"].every(feature =>
                front.observations.some(item => item.feature === feature && item.value !== "unreadable" && item.photoIndices.includes(index)));
        if (gameLabel || baseLabel || clearFront) return { gameLabel, baseLabel, catalogHolo, index, number: number.number };
    }
    return null;
}
