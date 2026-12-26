import type { IdentityField, ListingReview } from "../../../shared/listing-review.ts";
import type { CardSearchRequest } from "../../../shared/card-search.ts";
import { compareCardNumbers, normalizeCardNumber } from "../../../shared/card-number.ts";
import { isTwoEditionSet } from "../../../shared/catalog-photo.ts";
import { catalogSetName, observedSetName, promoWords, setsAgree } from "../../../shared/sets.ts";
import { plainText as norm } from "../../../shared/text.ts";
import type { Extraction } from "../listing-review.ts";
import { copyrightPrint } from "../listing-printing.ts";
import { normalizedValue, normalizeObservedFinish, same } from "../identity-values.ts";
import type { LabelView } from "./certificate.ts";
import { GRADE_WORDS, gradeWordDisagrees, labelEdition, labelGradeNumber, labelGrader, labelRelease, psaBaseSetLabel, readLabelText } from "./label-read.ts";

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

const GRADE_WORD_ONLY = new RegExp(`^(?:${GRADE_WORDS})\\+?$`, "i");
type Entry = Record<string, unknown>;
const entry = (value: unknown): value is Entry => Boolean(value) && typeof value === "object" && !Array.isArray(value);

/** A slab answer ready for the strict checks every listing reading passes. A label whose grade was read plainly used to be
 * thrown away whole over a side detail. Each detail below is dropped or settled by itself; a doubt about the grading company
 * or the grade is left in place, so those answers still fail. */
export function tidySlabAnswer(answer: Entry): Entry {
    let { observations, unreadableFields, printingAssessment } = answer;
    if (Array.isArray(observations) && Array.isArray(unreadableFields)) {
        const unread = new Set<unknown>(unreadableFields);
        // "No edition designation visible on the card; label line unclear ..." explains a missing value. It isn't one.
        observations = observations.filter(item => {
            const essay = entry(item) && ["edition", "finish"].includes(item.field as string) && typeof item.value === "string" && item.value.length > 100;
            if (essay) unread.add(item.field);
            return !essay;
        });
        // The label gives the number and the card's own small print can't be read: the number was still read.
        if ((observations as unknown[]).some(item => entry(item) && item.field === "number" && item.source === "photo")) unread.delete("number");
        unreadableFields = [...unread];
    }
    // A feature that no photo shows ("not applicable to this card layout") has no photo to cite. Left out, it proves nothing.
    if (entry(printingAssessment) && entry(printingAssessment.features)) {
        const { features, ...rest } = printingAssessment;
        const uncited = (item: unknown) => entry(item) && item.value === "unreadable" && Array.isArray(item.photoIndices) && !item.photoIndices.length;
        if (Object.values(features as Entry).some(uncited)) printingAssessment = { ...rest,
            observations: Object.entries(features as Entry).filter(([, item]) => !uncited(item)).map(([feature, item]) => entry(item) ? { feature, ...item } : null) };
    }
    return { ...answer, observations, unreadableFields, printingAssessment };
}

/** The label reading as the reconciler sees it: recognized label spellings
 * normalized (a qualifier never becomes a plain grade), then the transcript's
 * own grader, grade, release, finish and edition added as photo readings. */
export function prepareSlabReading(reading: Extraction, views: LabelView[]): Extraction {
    reading = { ...reading, observations: reading.observations.filter(item => {
        if (item.source !== "photo") return true;
        // A misspelled company would count as proof of another grader during reconciliation.
        if (item.field === "grader") {
            const grader = labelGrader(item.value);
            if (!grader) return normalizedValue("grader", item.value) === "raw";
            item.value = grader;
        }
        // A rarity leaves the stamp check in charge. An unfamiliar printing still raises a doubt.
        if (item.field === "edition") return !/\b(?:no|not|none|blank|empty|without)\b/i.test(item.value) &&
            (!!labelEdition(item.value) || /\b(?:ed(?:ition)?|(?:re)?print(?:ing|ed)?|stamp(?:ed)?)\b|^\s*(?:1st|first)\s*$/i.test(item.value));
        return true;
    }) };
    // "EX-MT" beside "6" is the word half of the same grade line, not a second grade.
    if (reading.observations.some(item => item.field === "grade" && item.source === "photo" && labelGradeNumber(item.value)))
        reading.observations = reading.observations.filter(item => !(item.field === "grade" && item.source === "photo" && GRADE_WORD_ONLY.test(item.value.trim())));
    for (const item of reading.observations) {
        if (item.source !== "photo") continue;
        // PSA prints the finish onto the name: "DARK RAICHU-HOLO".
        if (item.field === "name") item.value = item.value.replace(/\s*[-\u2013\u2014]\s*(?:(?:reverse|rev\.?)\s+)?holo(?:foil)?$/i, "");
        if (item.field === "set") item.value = catalogSetName(observedSetName(item.value));
        if (item.field === "set" && /^(?:1999 )?(?:pokemon )?(?:english )?base(?: set)?(?: 1999)?$/.test(norm(item.value)) &&
            views.some(v => v.photoIndex === item.photoIndex && labelRelease(v.text) === "Base Set")) item.value = "Base Set";
        // A label's grade line ("MINT 9", "GEM MT 10") is the grade; a qualifier never matches.
        if (item.field === "grade") item.value = labelGradeNumber(item.value) ?? item.value;
        if (item.field === "finish") item.value = normalizeObservedFinish(item.value) ?? item.value;
    }
    return withoutDoubtfulGrade(withSlabTranscript(reading, views), views);
}

/** A PSA number that contradicts its own printed word is no reading of the grade: it proves neither the requested slab nor
 * another one. Without it the label is unsure, and a copy the buyer wants isn't turned down for a misread digit. */
function withoutDoubtfulGrade(reading: Extraction, views: LabelView[]): Extraction {
    const photo = (field: IdentityField) => reading.observations.filter(item => item.field === field && item.source === "photo");
    if (!photo("grader").some(item => item.value === "PSA")) return reading;
    const texts = [...views.map(view => view.text), ...photo("grade").map(item => item.evidence)];
    return { ...reading, observations: reading.observations.filter(item => item.field !== "grade" || item.source !== "photo" || !gradeWordDisagrees(texts, item.value)) };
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

/** Words on a label for a version other than the ordinary one. */
const OTHER_VERSION = /\b(?:staff|stamp\w*|pre-?release|winner|championships?|league|error|misprint|jumbo|reverse|cosmos|celebrations?|anniversary|japanese|chinese|korean)\b/i;
/** The photo whose label prints the wanted set before the wanted number and the card's name after it ("2023 POKEMON SVP EN #085 PIKACHU/...").
 * Null when any label prints another number or another version, or a label's finish isn't the wanted one. */
function labelNamesCard(views: LabelView[], criteria: Required<CardSearchRequest>): number | null {
    let named: number | null = null;
    for (const { text, photoIndex } of views) {
        const printed = /^(.*?)#\s*([a-z]{0,5}\d{1,4}[a-z]?)\b(.*)$/is.exec(text), finish = normalizeObservedFinish(norm(text));
        if (OTHER_VERSION.test(text) || finish && criteria.finish !== "any" && finish !== criteria.finish) return null;
        if (!printed) continue;
        if (compareCardNumbers(printed[2]!, criteria.number) !== true) return null;
        if (setsAgree(printed[1]!.trim(), criteria.set) && (" " + norm(printed[3]!) + " ").includes(` ${norm(criteria.name).split(" ")[0]} `)) named ??= photoIndex;
    }
    return named;
}
/** A promo is no "special printing" or anniversary reprint of itself, unless a stamp was seen on the card. */
function asPromo(reading: Extraction, criteria: Required<CardSearchRequest>): Partial<Extraction> {
    const marks = reading.printingAssessment;
    if (!promoWords(criteria.set) || marks?.observations.some(item => item.feature === "variant-stamp" && item.value === "present")) return {};
    return { issues: reading.issues.filter(issue => issue !== "special-printing"), ...(marks && { printingAssessment: { ...marks,
        observations: marks.observations.map(item => item.feature === "anniversary-mark" ? { ...item, value: "absent" as const } : item) } }) };
}
/** With its number unread, a slab of the right name and set isn't another card for its foil alone when the catalog knows this one in one
 * finish only. It stays open for another look, and is never accepted here. Pikachu 085, item 128255258737, December 25. */
function withOnlyFinish(reading: Extraction, views: LabelView[], criteria: Required<CardSearchRequest>, onlyFinish?: string): Extraction {
    const seen = (field: IdentityField) => reading.observations.filter(item => item.source === "photo" && item.field === field).map(item => item.value);
    if (!onlyFinish || onlyFinish !== criteria.finish || seen("number").length ||
        views.some(({ text }) => /#\s*[a-z]{0,5}\d/i.test(text) || OTHER_VERSION.test(text) || normalizeObservedFinish(norm(text))) ||
        !seen("name").length || !seen("name").every(name => norm(name) === norm(criteria.name)) || !seen("set").length || !seen("set").every(set => setsAgree(set, criteria.set))) return reading;
    return { ...reading, ...asPromo(reading, criteria), observations: reading.observations.map(item => item.source === "photo" && item.field === "finish" && item.value !== onlyFinish
        ? { ...item, value: onlyFinish, evidence: `The catalog lists this card only as ${onlyFinish}` } : item) };
}
/** A slab's label settles what a look through its holder only guesses at. When it names the wanted card, foil the catalog's only finish
 * rules out is a glare, and a promo is no "special printing" or anniversary reprint of itself. Pikachu 085, December 25: 18 of 18
 * PSA 9 slabs were turned down. A stamp seen on the card, another number or other words on the label still count. */
export function slabAsLabelled(reading: Extraction, views: LabelView[], criteria: Required<CardSearchRequest>, onlyFinish?: string): Extraction {
    const photoIndex = labelNamesCard(views, criteria);
    if (photoIndex === null) return withOnlyFinish(reading, views, criteria, onlyFinish);
    const words = new Set(norm(criteria.name).split(" ")), evidence = views.find(view => view.photoIndex === photoIndex)!.text.slice(0, 220);
    const settled = new Map<IdentityField, string>([["set", criteria.set], ["number", criteria.number], ...(onlyFinish && onlyFinish === criteria.finish ? [["finish", onlyFinish] as const] : [])]);
    // A clear reading of another card in the holder is left alone. "085/SVP EN" and "Pikachu/Grey Felt Hat" are this one.
    if (reading.observations.some(item => item.source === "photo" && (item.field === "number" && compareCardNumbers(item.value.split("/")[0]!, criteria.number.split("/")[0]!) !== true ||
        item.field === "name" && !norm(item.value).split(" ").every(word => words.has(word))))) return reading;
    return { ...reading,
        observations: [...reading.observations.filter(item => item.source !== "photo" || !settled.has(item.field)).map(item => item.source === "photo" && item.field === "name" ? { ...item, value: criteria.name } : item),
            ...[...settled].map(([field, value]) => ({ field, value, source: "photo" as const, photoIndex,
                evidence: field === "finish" ? `The label names this card, which the catalog lists only as ${value}` : evidence }))],
        unreadableFields: reading.unreadableFields?.filter(field => !settled.has(field)),
        ...asPromo(reading, criteria) };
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
