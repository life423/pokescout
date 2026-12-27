import { NEAR_MINT_FROM } from "../../shared/photo-grade.ts";
import { separateDamageClaims, structuralDamage } from "./structural-damage.ts";
import type { ConditionAssessment, ListingReview } from "../../shared/listing-review.ts";

export const CONDITION_LABELS = ["mint", "near-mint", "lightly-played", "moderately-played", "heavily-played", "damaged"] as const;
const AREAS = ["front", "back", "corners", "edges", "surface", "centering"] as const;
const SEVERITIES = ["none-visible", "minor", "moderate", "major", "unassessable"] as const;
/** The in-person grader's finer scale. "trace" is a flaw found only by looking closely. The listing search
 * keeps SEVERITIES in its own schema, so its saved photo checks and their grades are unaffected. */
export const FINE_SEVERITIES = ["none-visible", "trace", "minor", "moderate", "major", "unassessable"] as const;
/** The longest answer accepted: characters of summary and of each finding, and how many findings. */
export const CONDITION_LIMITS = { summary: 320, detail: 220, findings: 18 } as const;
export const CONDITION_SCHEMA = {
    type: "object", additionalProperties: false, required: ["condition", "grade", "summary", "confidence", "coverage", "findings"],
    properties: {
        condition: { type: ["string", "null"], enum: [...CONDITION_LABELS, null] }, grade: { type: ["integer", "null"], minimum: 1, maximum: 10 },
        summary: { type: "string" }, confidence: { type: "string", enum: ["high", "medium", "low"] },
        coverage: { type: "object", additionalProperties: false, required: ["front", "back", "surface"],
            properties: { front: { type: "boolean" }, back: { type: "boolean" }, surface: { type: "boolean" } } },
        findings: { type: "array", items: { type: "object", additionalProperties: false, required: ["area", "detail", "photoIndices", "severity"],
            properties: { area: { type: "string", enum: AREAS }, detail: { type: "string" }, photoIndices: { type: "array", items: { type: "integer" } },
                severity: { type: "string", enum: SEVERITIES } } } },
    },
};

/** Keep the original schema stable for accepted legacy evidence/cache reads. */
export const DUAL_GRADE_CONDITION_SCHEMA = {
    ...CONDITION_SCHEMA,
    // Structured output is written in property order. Findings and the summary
    // come first so the observed wear shapes the condition and both grades.
    required: ["findings", "coverage", "summary", "confidence", "condition", "grade", "cgcGrade"],
    properties: { findings: CONDITION_SCHEMA.properties.findings, coverage: CONDITION_SCHEMA.properties.coverage,
        summary: CONDITION_SCHEMA.properties.summary, confidence: CONDITION_SCHEMA.properties.confidence,
        condition: CONDITION_SCHEMA.properties.condition, grade: CONDITION_SCHEMA.properties.grade,
        cgcGrade: { type: ["number", "null"], enum: [...Array.from({ length: 19 }, (_, index) => 1 + index / 2), null] },
    },
};

const PSA_STANDARD = `PSA: 10 is virtually perfect, with four perfectly sharp corners, full original gloss and about 55/45 front centering. 9 is superb with only one minor flaw such as slightly off-white borders or a minor printing imperfection, about 60/40. 8 looks Mint at first glance and allows only the slightest fraying at one or two corners, about 65/35. 7 shows slight surface wear on close inspection and slight fraying on some corners, with most gloss retained, about 70/30. 6 has visible surface wear, slightly graduated corner fraying or a very light scratch. 5 shows very minor corner rounding becoming evident, minor edge chipping, more visible surface wear and several light scratches. 4 has slightly rounded corners and noticeable but modest wear, scuffing or scratches. 3 and below have rounded corners, heavier wear, staining or creasing.`;
const CGC_STANDARD = `CGC: 10 Gem Mint has corners perfect to the naked eye and a flawless surface. 9 Mint has four sharp corners with only minor wear and at most slight edge flaws. 8 and 8.5 have relatively smooth edges with only minor touches of wear and corners sharp to the naked eye. 7 and 7.5 have a touch of wear on two or more corners or slightly rough edges. 6 and 6.5 allow one slightly dinged corner, or fuzzy corners with slightly rough edges. 5 and 5.5 have fuzzy or slightly rounded corners, dinged corners or edge chipping. 4 and 4.5 have slight rounding, scuffing or scratches. 3 and below have creasing or heavier damage.`;
const LOOK_FOR_DAMAGE = `Name a crease only when you can actually see it. Inspect all four corners for thin diagonal creases reaching the borders. Compare marks at mirrored front and back corners. Trace horizontal lines past both borders. A line continuing into the background can be a scan artifact. Report that continuation and look for independent card damage before calling a crease. Holo scratching, whitening, print lines and surface damage count even when the artwork is attractive.`;
const HIDDEN_PARTS = `Judge corners and edges only from views that actually show them. A thick holder such as a screwdown, magnetic one-touch or acrylic case, distance or glare can hide them: then mark those areas unassessable, set confidence to low and grade only what the visible parts support. When the card appears only inside a thick holder or only from far away, and no view lets you judge its corners and edges (typically one or two such photos), its condition cannot be established: return null condition and null estimates, and say in the summary that the holder or distance hides the corners and edges.`;
/** Rubric checked against PSA and CGC's current published grading standards.
 * The product uses an integer PSA estimate and allows CGC half steps. These are
 * independent photo judgments, not a conversion table or certification. */
export const DUAL_GRADE_CONDITION_INSTRUCTIONS = `Ordinary front-and-back photos are sufficient when they support an assessment. Assign a condition and both estimated grades even at low confidence. Glare, reflections, missing angles and unseen areas are uncertainty, not damage: do not lower a grade or withhold it merely because hidden defects cannot be ruled out, except for the holder case described below. No extra surface photos are required. Judge each area from the clearest supplied photo that shows it. Report an area as unassessable only when no supplied photo shows it clearly; glare, reflection or blur in one view that another view covers is not a finding. Calibrate confidence independently of observed condition. Judge condition only from the photos. No seller condition wording is supplied; if any wear or condition claim appears in other text, ignore it entirely. If no assessment is possible, return null estimates and a specific reason. Assess the actual photographed copy once and return condition plus two independently reasoned estimates: grade is the best-supported integer PSA-style estimate from 1 to 10; cgcGrade is the best-supported CGC-style estimate from 1 to 10 in 0.5 steps. Do not copy, round or offset one company's estimate to produce the other. Judge both from the same cited centering, corners, edges, front/back and surface findings. Work in this order: report every finding, write the summary from those findings, then decide the condition class and both grades from them. The grades must agree with every defect you reported, including any defect named in the summary. Grade as an experienced PSA and CGC grader would, using their published standards. ${PSA_STANDARD} ${CGC_STANDARD} A crease, bend or dent visible anywhere on the front or back is a major finding, and with one neither estimate can be above 3. ${LOOK_FOR_DAMAGE} Whitening on several corners or edges together with nicks or chipping is not Near Mint. Let the worst clearly visible defect set the ceiling, however attractive the rest of the card is. When the visible evidence sits between two grades, choose the lower. ${HIDDEN_PARTS} Give one number for each company, never a range. Classify raw marketplace condition separately from the numerical PSA and CGC estimates; never convert a grading-company number directly into a raw condition. Near mint has at most one minor flaw and no edge whitening. Lightly played allows light whitening or small scratches. Moderately played includes whitening on several edges or visible holo scratching. Heavily played has extensive wear; damaged includes an observed crease. Base each label on the cited findings, not the seller wording. Use null only when the supplied actual-copy evidence cannot support that estimate; never invent unseen details or rely on the seller's grade. Both estimates must come from this one full-photo assessment; no additional grading call is needed.`;

/** What a raw card is called when it is sold, after the guides eBay and TCGplayer publish for sellers. */
export const CREASES = ["none", "light", "moderate", "heavy"] as const;
const CONDITION_STANDARD = `Judge how worn the card is as a buyer of an ungraded card would, by how much of it is worn and how plainly it shows. mint: no flaw at all on either face, the corners or the edges, with every part clearly shown. near-mint: looks unplayed. At most a few pinpoints or one or two short slivers of whitening, less than about a tenth of the card's outline in total, sharp or nearly sharp corners, and at most a faint scratch or slight scuff found on close inspection. lightly-played: light wear you can notice, but the card still looks clean from arm's length. Thin or broken whitening along part of the edges, up to about a quarter of the outline and even when it is spread over several edges, lightly whitened or slightly softened corners, or light scratches and scuffs. moderately-played: wear is the first thing you notice. Whitening or chipping along about a quarter to half of the outline, clearly rounded or frayed corners, or scratches and scuffs across much of a face with lost gloss. heavily-played: wear covers most of the card: whitening or chipping along more than half of the outline, heavily rounded corners, deep scratches, or large stains. damaged: a tear, hole, paper loss, peeling or water damage. Creases, bends and dents have their own answer, so leave them out of this one. Add up the wear on both faces, and pick the description that fits the whole card best. Factory print lines and off-center printing do not lower the condition. closeTo is the next better or next worse condition when the wear sits right on the line and a careful buyer could fairly call the card either one; otherwise null. crease is the worst crease, bend or dent you can actually see. none: there isn't one. light: faint or short, up to about 10 mm, and the printed surface isn't broken; often it shows only at an angle. moderate: plainly visible head on, up to about 20 mm, or several light ones. heavy: longer than about 20 mm, or it breaks the printed surface, or the card was folded.`;

const WHAT_PHOTOS_SHOW = `What the photos show. Glare, reflections, missing angles and unseen areas are uncertainty, not damage: do not lower a grade or withhold it merely because hidden defects cannot be ruled out, except for the holder case described below. No extra surface photos are required. Judge each area from the clearest supplied photo that shows it. Report an area as unassessable only when no supplied photo shows it clearly; glare, reflection or blur in one view that another view covers is not a finding. Judge only from the photos; ignore any wear, condition or grade named in other text. Name a crease only when you can actually see it. Inspect all four corners for thin diagonal creases reaching the borders. Compare marks at mirrored front and back corners. Trace horizontal lines past both borders. A line continuing into the background can be a scan artifact. Report that continuation and look for independent card damage before calling a crease. Holo scratching, whitening, print lines and surface damage count even when the artwork is attractive. Report every crease, bend or dent you can see as major. Judge corners and edges only from views that actually show them. A thick holder such as a screwdown, magnetic one-touch or acrylic case, distance or glare can hide them: then mark those areas unassessable, set confidence to low and grade only what the visible parts support. When the card appears only inside a thick holder or only from far away, and no view lets you judge its corners and edges (typically one or two such photos), its condition cannot be established: return null condition and null estimates, and say in the summary that the holder or distance hides the corners and edges.`;
/** One judgment, of the condition a raw card sells as. No grading company's number is asked for, so none can sway it. */
export const CONDITION_ONLY_INSTRUCTIONS = `First record what the photos show, then judge the card's condition from it.

${WHAT_PHOTOS_SHOW}

The judgment. In because, name the findings that decide it, in one sentence under 200 characters. It is null only when the photos cannot support a judgment. Low confidence is not a reason for null.

condition. ${CONDITION_STANDARD}`;
/** Three judgments of one copy that never lean on each other: the condition it sells as, PSA's grade and CGC's grade. They
 * share only what was seen in the photos. */
export const SEPARATE_JUDGMENT_INSTRUCTIONS = `First record what the photos show, then judge it three separate times.

${WHAT_PHOTOS_SHOW}

The three judgments. condition, psa and cgc are answers to three different questions, and each has its own standard below. Take them one at a time, start each from the findings again, and act as if you had not seen the other two answers. Never work one out from another: a condition does not imply a grade, a grade does not imply a condition, and one company's grade does not imply the other's. They may point different ways, and that is a correct answer. In because, name the findings that decide this judgment under this standard, in one sentence under 200 characters, without naming another judgment. A judgment is null only when the photos cannot support that judgment. Low confidence is not a reason for null. For psa and cgc alike, a crease, bend or dent anywhere holds the grade to 3 or lower, the worst clearly visible defect sets the limit, and between two grades choose the lower.

condition. ${CONDITION_STANDARD}

psa. The whole number from 1 to 10 a PSA grader would give, by PSA's published standard. ${PSA_STANDARD}

cgc. The grade from 1 to 10 in steps of 0.5 a CGC grader would give, by CGC's published standard. ${CGC_STANDARD}`;

const cornersAndEdgesHidden = (findings: ConditionAssessment["findings"]) => ["corners", "edges"].every(area =>
    findings.some(item => item.area === area) && findings.filter(item => item.area === area).every(item => item.severity === "unassessable"));

/** A holder is mentioned, or neither the corners nor the edges could be seen. The stronger AI called four such worn cards near
 * mint, PSA 2 to 6 on their labels. */
export const wearHidden = ({ summary, findings }: ConditionAssessment) => cornersAndEdgesHidden(findings) ||
    [summary, ...findings.map(item => item.detail)].some(text => /\b(?:holder|slab|case|top[- ]?loader|screw[- ]?down|one[- ]?touch|magnetic|acrylic)s?\b/i.test(text));

export const unknownCondition = (summary = "Not enough photo detail to grade this card."): ConditionAssessment => ({
    condition: null, grade: null, summary, confidence: "low", coverage: { front: false, back: false, surface: false }, findings: [],
});
const record = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === "object" && !Array.isArray(value);
const text = (value: unknown, max: number) => typeof value === "string" && Boolean(value.trim()) && value.length <= max && !/[\u0000-\u001f]/.test(value);

/** Preserve observed defects, but never turn missing views or seller adjectives into a numerical grade. */
export function validConditionShape(input: unknown, photoCount: number): input is ConditionAssessment {
    if (!record(input) || ![6, 7].includes(Object.keys(input).length) || Object.keys(input).some(key => !["condition", "grade", "cgcGrade", "summary", "confidence", "coverage", "findings"].includes(key)) ||
        input.condition !== null && !CONDITION_LABELS.includes(input.condition as any) || input.grade !== null && (!Number.isInteger(input.grade) || Number(input.grade) < 1 || Number(input.grade) > 10) ||
        Object.hasOwn(input, "cgcGrade") && input.cgcGrade !== null && (typeof input.cgcGrade !== "number" || !Number.isInteger(input.cgcGrade * 2) || input.cgcGrade < 1 || input.cgcGrade > 10) ||
        !text(input.summary, CONDITION_LIMITS.summary) || !["high", "medium", "low"].includes(input.confidence as string) || !record(input.coverage) ||
        Object.keys(input.coverage).length !== 3 || !["front", "back", "surface"].every(key => typeof (input.coverage as Record<string, unknown>)[key] === "boolean") ||
        !Array.isArray(input.findings) || input.findings.length > CONDITION_LIMITS.findings) return false;
    for (const item of input.findings) {
        if (!record(item) || Object.keys(item).length !== 4 || !AREAS.includes(item.area as any) || !FINE_SEVERITIES.includes(item.severity as any) ||
            !text(item.detail, CONDITION_LIMITS.detail) || !Array.isArray(item.photoIndices) || item.photoIndices.length < 1 && item.severity !== "unassessable" || item.photoIndices.length > photoCount ||
            new Set(item.photoIndices).size !== item.photoIndices.length || item.photoIndices.some(index => !Number.isInteger(index) || index < 1 || index > photoCount)) return false;
    }
    return true;
}

/** New provider output must contain both fields; legacy stored readings may omit CGC. */
export function validDualGradeConditionShape(input: unknown, photoCount: number): input is ConditionAssessment & { cgcGrade: number | null } {
    return validConditionShape(input, photoCount) && Object.hasOwn(input, "cgcGrade");
}

export function validateConditionAssessment(input: unknown, photoCount: number, issues: readonly string[] = [], usage: "grade" | "search" = "grade"): ConditionAssessment {
    if (!validConditionShape(input, photoCount)) return unknownCondition();
    const findings = input.findings;
    const requested = input.coverage;
    const coverage = { front: false, back: false, surface: false };
    for (const area of ["front", "back", "surface"] as const)
        coverage[area] = requested[area] && findings.some(item => item.area === area && item.severity !== "unassessable");
    const reading: ConditionAssessment = { condition: input.condition, grade: input.grade, ...(Object.hasOwn(input, "cgcGrade") ? { cgcGrade: input.cgcGrade } : {}),
        summary: input.summary, confidence: input.confidence, coverage, findings };
    const noGrades = { grade: null, ...(Object.hasOwn(reading, "cgcGrade") ? { cgcGrade: null } : {}) };
    if (issues.includes("stock-photo") || issues.includes("multiple-cards")) return { ...reading, ...noGrades, condition: null, confidence: "low",
        summary: issues.includes("stock-photo") ? "The photos do not establish the condition of the actual copy." : "The photos do not establish one consistent copy." };
    // Coverage describes visibility, not a requirement for perfect photography.
    // The photographic assessment owns the estimate; never erase it using a
    // confidence threshold or a mechanical condition-to-grade conversion.
    if (input.condition === null || !findings.some(item => item.severity !== "unassessable"))
        return { ...reading, ...noGrades, condition: null };
    // When the assessment itself reports that neither the corners nor the edges
    // could be seen (a thick holder, distance or glare), it has no basis for a
    // condition or grade. Keep its findings and summary; show no grade.
    if (cornersAndEdgesHidden(findings)) return { ...reading, ...noGrades, condition: null, confidence: "low" };
    // Two photos or fewer of a card the assessment itself describes inside a thick holder cannot
    // establish its corners and edges, however the areas were rated.
    const thickHolder = /\b(?:screw[- ]?down|one[- ]?touch|magnetic (?:holder|case)|acrylic (?:holder|case))\b/i;
    if (photoCount <= 2 && [input.summary, ...findings.map(item => item.detail)].some(text => thickHolder.test(text)))
        return { ...reading, ...noGrades, condition: null, confidence: "low" };
    // A scan line can cross the card and the backdrop alike. A contradictory
    // crease reading needs clarification unless a separate finding confirms damage.
    const offCard = findings.filter(f => observedCrease(f) &&
        /\b(?:continues?|extends?|runs?) (?:past|beyond|outside) (?:both |the )?(?:card )?(?:edges?|borders?) (?:and )?(?:in|into|onto|across) (?:the )?(?:background|backdrop|mat)\b/i.test(f.detail));
    if (offCard.length && !findings.some(f => !offCard.includes(f) && observedCrease(f)))
        return { ...reading, ...noGrades, condition: null, confidence: "low",
            summary: "A line continues beyond the card into the background. Another angle is needed to confirm whether the card is creased." };
    // A reported cross-card line plus a mark on the opposite face can be a
    // fold seen from both sides. If reflections prevent a decision, withhold
    // the grade instead of declaring either a confirmed crease or a safe copy.
    const sideMark = (area: "front" | "back", pattern: RegExp) => findings.some(item =>
        item.area === area && item.photoIndices.length && item.detail.split(/[.!?;]/).some(part =>
            pattern.test(part) && !/\b(?:no|never|without|not a|not an)\s+(?:matching |visible )?(?:line|mark|scuff|scratch|diagonal)\b/i.test(part)));
    const crossLine = /\b(?:(?:diagonal|long|horizontal|vertical) line|line (?:runs |extends )?(?:across|crosses))\b/i;
    const mark = /\b(?:line|mark|scuff|scratch)\b/i;
    if (unresolvedPhotoFold(reading)) {
        return { ...reading, ...noGrades, condition: null, confidence: "low",
            summary: "Another angle is needed to check a possible fold." };
    }
    const uncertain = [reading.summary, ...findings.map(f => f.detail)].some(text =>
        /\b(?:glare|reflection|holder|sleeve)\w*\b.*\b(?:obscure\w*|limit\w*|uncertain|may|could|unclear)\b/i.test(text));
    if (uncertain && !findings.some(observedCrease) &&
        (sideMark("front", crossLine) && sideMark("back", mark) || sideMark("back", crossLine) && sideMark("front", mark)))
        return { ...reading, ...noGrades, condition: null, confidence: "low",
            summary: "A line on one face and a mark on the other may indicate a fold. Reflections prevent confirmation." };
    // Repeated lines crossing artwork or a border can be folds even without a
    // matching back mark. Keep identified print lines and reflections separate.
    const crossing = /\b(?:lines|(?:line[- ]like|linear) marks)\s+(?:(?:run|extend|running|extending) )?(?:cross(?:ing)?|across)\b[^.!?;]{0,70}\b(?:artwork|illustration|border|header|card face)\b/i;
    const resolved = /\b(?:lines|marks) (?:are|were|confirmed as) (?:clearly )?(?:print lines|scratches|reflections?|glare)\b|\bmove with (?:the )?(?:(?:sleeve|holder) )?(?:reflection|glare)\b/i;
    // Lines said to cross the foil or its pattern are scratches in the holo, which the wear limits already cover.
    const inFoil = /\b(?:lines|marks)\s+(?:(?:run|extend|running|extending) )?(?:cross(?:ing)?|across) (?:the |its )?(?:(?:front|back|lower|upper|left|right|dark|shiny|printed) ){0,2}(?:holo\w*|foil)\b/i;
    if (!findings.some(observedCrease) && !resolved.test(reading.summary) && findings.some(f =>
        (f.area === "front" || f.area === "surface" || f.area === "back") && f.photoIndices.length &&
        !resolved.test(f.detail) && foldWords(f.detail).search(DENIED_FOLD) < 0 && f.detail.split(/[.!?;]/).some(part => crossing.test(part) && !inFoil.test(part) &&
            !/\b(?:(?:no|without) (?:visible |clear |pale )?(?:lines|marks|linear marks)|print(?:ed|ing)? lines|on the sleeve|on the holder|(?:sleeve|holder) (?:has|shows))\b/i.test(part))))
        return { ...reading, ...noGrades, condition: null, confidence: "low",
            summary: "Several lines cross the card. Another angle is needed to tell whether they are folds." };
    // Prose without supporting photo evidence is a conflict, not a numeric grade.
    if (photoStructure(reading.summary) === "confirmed" && !findings.some(observedCrease))
        return { ...reading, ...noGrades, condition: null, confidence: "low" };
    const obscured = findings.some(item => item.area === "surface" &&
        /\b(?:glare|reflection)\b.*\b(?:prevents?|blocks?|obscures?|hides?)\b.*\b(?:judging|assessing|evaluating|most|entire|whole|all)\b/i.test(item.detail) &&
        !/\b(?:no|not|without)\b/i.test(item.detail));
    if (obscured) {
        reading.confidence = "low";
        reading.coverage.surface = false;
    }
    return withinFindings(reading, usage);
}

/** Words that can stand between a denial and the damage it denies: "no clear deep scratch or crease". */
const LISTED = String.raw`(?:(?:a|an|any|other|evidence of|signs? of|anything like|visible|definite|clear|obvious|distinct|clearly|identifiable|discernible|observed|confirmed|established|apparent|true|real|actual|deep|severe|heavy|extensive|major|minor|large|noticeable|prominent|card|corner|edge|surface|holo|foil|scratch(?:es|ing)?|scuffs?|marks?|stains?|dents?|breaks?|splits?|tears?|peel(?:ing)?|whitening|damage|fold|or|nor|and)[\s,]+){0,12}`;
/** Ways to say "no" without the word: "neither view establishes a crease", "nothing suggests a bend", "it doesn't show a dent",
 * "a reflection rather than a crease". Only the words up to the denied damage go, so damage named elsewhere in the sentence still
 * counts: "the crease breaks the back, while neither front view confirms scratches". Abra 43/102, December 26: the grader gave a
 * 7 and wrote of a hairline that "neither shows a definite crease", which was read as a crease and made the copy Damaged. */
const denied = (damage: string) => {
    const seen = String.raw`shows?|has|have|displays?|reveals?|establish(?:es)?|confirms?|proves?|suggests?|indicates?|looks? like|appears? to (?:be|show)|(?:is|are) (?:clear|distinct|sharp) enough to (?:confirm|establish|prove|show)`;
    // "Neither face shows a convincing scuff, dent or crease": any describing word may stand in the list, but not one that starts something new.
    const list = String.raw`(?:the (?:lines?|marks?|spots?) (?:as|is|are|to be) )?(?:(?!(?:the|this|that|its|where|which|while|because|as|is|are|at|on|in|near|from|for|beyond|besides?|except|than|with|crosses|runs)\b)[a-z'’-]+(?:\s+|,\s*(?!(?:an?|one)\b))){0,12}`;
    return new RegExp(String.raw`\b(?:(?:neither|none|nothing)(?: (?!(?:and|or|as|is|are|was|were|while|where|that|which|fold)\b)[a-z'’-]+){0,5}? (?:(?:${seen}) ${list}|(?:is|are|was|were) (?:(?:clearly |definitely )?(?:confirmed|established|proven|identified) as )?${LISTED})|` +
        String.raw`(?:neither(?= (?:an? )?(?:fold|scratch|dent|bend))|nor (?:is|are) there|(?:does|do|did)n['’]t (?:clearly |definitely )?(?:establish|confirm|prove|show|reveal|look like|appear to be)|(?:is|are|was|were)n['’]t(?: clearly| definitely)?(?: (?:confirmed|established) as)?|rather than|instead of) ${LISTED})(?:${damage})\b(?![- ]like\b)`, "gi");
};
const DENIED_FOLD = denied(String.raw`fold|dent(?:s|ed)?|indentations?|wrinkl(?:es?|ing)|pressure[- ]marks?`), DENIED_WEAR = denied("paper loss|water damage|peeling|whitening|scratch(?:es|ing)?|chip(?:s|ping)|nicks");
const LISTED_FOLD = new RegExp(String.raw`\b(?:no|without|not a|not an)\s+${LISTED}fold\b(?![- ]like\b)`, "g");

// Consume only negated wear lists. An arbitrary span after "no" can swallow
// a second, independent finding ("no scratch on front and a crease on back").
const foldWords = (text: string) => text.toLowerCase().replace(/\b(?:creas(?:e[ds]?|ing)|bend(?:s|ing)?|bent|fold(?:ed|s|ing)?)\b/g, "fold");
function photoClaim(part: string): string {
    return foldWords(part)
        .replace(DENIED_FOLD, "unmarked")
        // A line the grader looked at and did not find to be a crease. Its grade already allows for it: withholding
        // the grade for this wording refused sound grades on slabs from PSA 4 to 10.
        .replace(/\b(?:does|do|did) not (?:clearly )?(?:establish|confirm|prove|show)(?= )|\bnot (?:confirmed|established) as(?= )/g, "no")
        .replace(LISTED_FOLD, "no mark")
        .replace(/\b(card|copy) in (?:a |the )?(?:clear )?(?:sleeve|holder|toploader)\b/g, "$1");
}

function possiblePhotoFold(words: string): boolean {
    if (!/\bfold\b/.test(words)) return false;
    const alternative = /\b(?:or|versus|vs)\b/.test(words);
    const holder = /\b(?:on|in|of) (?:the |a )?(?:sleeve|holder|toploader|slab|case)\b|\b(?:sleeve|holder|toploader|slab|case) (?:has|is|shows|fold)\b/.test(words);
    if (holder && !(alternative && /\bcard\b/.test(words)) &&
        !/\b(?:cannot|can't|unable to)\s+(?:tell|determine|exclude|rule out)\b/.test(words)) return false;
    if (/\b(?:not (?:a |an )?|no (?:evidence of (?:a )?|visible |definite |possible |clear )?|without (?:a )?)(?:card )?fold\b|\bfold[- ]free\b/.test(words)) return false;
    return words.includes("?") || /\b(?:neither|none|nothing)\b.{0,40}\b(?:rules? out|excludes?)\b.{0,40}\bfold\b/.test(words) || /\bfold[- ]like\b|\bfold (?:is |was )?not (?:confirmed|ruled out|excluded)\b/.test(words) ||
        /\b(?:possible|possibly|potential|suspected|may|might|could|appears to be|looks like|cannot|can't|unable to|unclear|uncertain|unconfirmed)\b.{0,70}\bfold\b/.test(words) ||
        /\bfold (?:is |remains )?(?:possible|suspected|uncertain|unconfirmed|(?:cannot|can't|could not) be (?:ruled out|excluded|confirmed))\b/.test(words) ||
        /\bfold or (?:a |an )?(?:(?:faint|slight|light|small|minor|subtle|thin) )?(?:reflection|glare|print line|scratch|sleeve|scuff)\b/.test(words) ||
        /\b(?:reflection|glare|print line|scratch|sleeve|scuff) or (?:a |an )?(?:(?:faint|slight|light|small|minor|subtle|thin) )?(?:card )?fold\b/.test(words);
}

/** Said of a mark that ends at the card, which is how the grader tells a crease in the card from a line in its holder or
 * behind it: "a crease crosses the corner without continuing into the background". It denies nothing about the crease. */
const STOPS_AT_CARD = /,?\s*(?:\b(?:and|but|that|which)\s+)?\b(?:(?:do|does|did)(?: not|n['’]t)|without|with no|no)\s+(?:(?:visibl[ey]|clear(?:ly)?|obvious(?:ly)?)\s+)?(?:continu|exten)\w*\s+(?:in|into|onto|to|across|past)\s+the\s+(?:background|backdrop|holder|sleeve|toploader|surface behind it)\b/gi;

// Photo prose only. Keep negative lists together, but separate "crease,
// no dents" and "no creases, possible bend" into independent claims.
function photoStructure(text: string): "confirmed" | "unresolved" | "none" {
    let unresolved = false;
    // Qualifiers about how far a known crease extends, lost colour or
    // visibility from the other side do not negate the crease itself.
    const parts = separateDamageClaims(text.replace(STOPS_AT_CARD, "")).split(/[.!;]|(?<=\?)|\b(?:but|however|although|though)\b|,\s*(?=(?:no|without|possible|potential|suspected|not visible from)\b)|\band\s+(?=(?:(?:a |an )?(?:possible|potential|suspected|confirmed)\b|a (?:visible|clear|crease|bend|fold)\b|(?:may|might|could) (?:reach|extend|continue)\b))|\bwithout (?=colou?r loss\b)/i);
    for (const part of parts) {
        const words = photoClaim(part);
        if (possiblePhotoFold(words)) {
            unresolved = true;
            continue;
        }
        if (structuralDamage(words)) return "confirmed";
    }
    return unresolved ? "unresolved" : "none";
}

/** Use the same uncertainty gate on new assessments and already reviewed finalists. */
export function unresolvedPhotoFold(assessment: ConditionAssessment): boolean {
    if (assessment.findings.some(observedCrease)) return false;
    return possibleFolds(assessment).length > 0 || photoStructure(assessment.summary) === "unresolved";
}
/** The findings that name a line or mark that could be a fold. */
export const possibleFolds = (assessment: ConditionAssessment) =>
    assessment.findings.filter(f => f.photoIndices.length && photoStructure(f.detail) === "unresolved");

/** A raw copy is recommended only when Phase 2 could see what it graded. Others stay among the checked copies. */
export function recommendable(review: Pick<ListingReview, "conditionAssessment" | "cautiousGrade">): boolean {
    const assessment = review.conditionAssessment;
    // It already counts as the worst its photos allow.
    if (review.cautiousGrade && assessment) return true;
    if (!assessment || assessment.confidence === "low" || !assessment.coverage.front || !assessment.coverage.back) return false;
    // A specifically unresolved fold is a purchase risk even without a
    // mirrored mark. Generic glare and moving reflections aren't folds.
    if (unresolvedPhotoFold(assessment)) return false;
    const seen = (area: string) => assessment.findings.some(finding => finding.area === area && finding.severity !== "unassessable");
    return seen("corners") || seen("edges");
}

/** A positive, cited card crease matters even when its severity is understated. */
export function observedCrease(finding: ConditionAssessment["findings"][number]): boolean {
    return ["trace", "minor", "moderate", "major"].includes(finding.severity) && finding.photoIndices.length > 0 &&
        photoStructure(finding.detail) === "confirmed";
}
const affirmative = (text: string, pattern: RegExp) => text.replace(DENIED_WEAR, "unmarked").split(/[.!?;]|\b(?:but|however)\b/i).some(part => pattern.test(part) &&
    !/\b(?:no|not|without|never|possible|possibly|may|might|could|if)\b/i.test(part));
const observedHoloScratch = (item: ConditionAssessment["findings"][number]) => item.photoIndices.length > 0 &&
    ["minor", "moderate", "major"].includes(item.severity) && ["front", "back", "surface"].includes(item.area) &&
    affirmative(item.detail, /\b(?:holo|foil)\w*\b.*\bscratch\w*\b|\bscratch\w*\b.*\b(?:holo|foil)\w*\b/i);
const severeWear = (item: ConditionAssessment["findings"][number]) => item.photoIndices.length > 0 &&
    item.severity !== "none-visible" && item.severity !== "unassessable" && !/\b(?:sleeve|holder|case|toploader|possibly|uncertain)\b/i.test(item.detail) &&
    affirmative(item.detail, /\b(?:paper loss|water damage|peeling|(?:extensive|severe|heavy) (?:edge )?whitening)\b/i);
// Separate repeated corner whitening from edge loss on both faces.
// A single mark mentioned twice, glare or marks on a holder do not qualify.
function distributedWear(findings: ConditionAssessment["findings"]) {
    const cited = findings.filter(f => f.photoIndices.length && (f.severity === "minor" || f.severity === "moderate") &&
        !/\b(?:sleeve|holder|toploader|case|reflection|glare|unclear)\b/i.test(f.detail));
    return cited.some(f => f.area === "corners" &&
        affirmative(f.detail, /^(?=.*\bwhiten\w*\b)(?=.*\b(?:multiple|several|many|all|three|four)\s+(?:back\s+)?corners\b)/i)) &&
        cited.some(f => f.area === "edges" && affirmative(f.detail,
            /^(?=.*\b(?:chips|nicks|chipping)\b)(?=.*\bfront\b)(?=.*\b(?:back|reverse)\b)/i));
}
/** Conservative product ceiling from the assessment's own area findings.
 * Multiple independently cited worn areas reduce confidence in a high grade;
 * this is an app safeguard, not an official grading-company formula. */
export function findingsCeiling(findings: ConditionAssessment["findings"]): number {
    const worst = (area: string) => Math.max(-1, ...findings.filter(item => item.area === area && item.severity !== "unassessable")
        .map(item => ({ "none-visible": 0, trace: 0.5, minor: 1, moderate: 2, major: 3 } as Record<string, number>)[item.severity]!));
    const wear = ["corners", "edges", "surface"].map(worst), sides = ["front", "back"].map(worst), centering = worst("centering");
    let ceiling = 10;
    // Barely visible flaws rule out a perfect card, and several rule out a 9, but they never add up to visible
    // wear: PSA allows a 9 one minor flaw and an 8 the slightest fraying at a corner or two.
    const traces = [...wear, ...sides].filter(level => level === 0.5).length;
    // PSA allows a 10 about 55/45, but lifting this limit doubled the 8s shown as a 10 (5 to 10 of 38 on December 24).
    // Any centering flaw counts: borders further off than a trace cannot leave a 10 open.
    if (traces || centering > 0) ceiling = 9;
    if (wear.filter(level => level === 0.5).length >= 2) ceiling = 8;
    if (wear.some(level => level === 1)) ceiling = 8;
    if (wear.filter(level => level >= 1).length >= 2) ceiling = 7;
    if (wear.every(level => level >= 1)) ceiling = 6;
    if (wear.some(level => level === 2)) ceiling = 6;
    if (wear.filter(level => level >= 2).length >= 2 || distributedWear(findings)) ceiling = 5;
    if (findings.some(observedHoloScratch)) ceiling = Math.min(ceiling, 6);
    if (findings.some(severeWear) || [...wear, ...sides].some(level => level === 3)) ceiling = 4;
    // An explicitly observed crease is more severe than a generic major mark.
    // Do not infer it from negated or speculative text.
    if (findings.some(observedCrease)) ceiling = 3;
    // Centering can limit higher grades. Once wear already caps a copy at
    // five or below, do not subtract again for the same border findings.
    if (centering >= 1 && ceiling > 5 && wear.some(level => level >= 1)) ceiling--;
    if (centering === 2) ceiling = Math.min(ceiling, 7);
    if (centering === 3) ceiling = Math.min(ceiling, 5);
    return ceiling;
}
/** Raw marketplace condition is based on reported wear, not a conversion from PSA or CGC. */
export function conditionFromFindings(findings: ConditionAssessment["findings"]): typeof CONDITION_LABELS[number] {
    const wear = findings.filter(item => (["corners", "edges", "surface"].includes(item.area) || observedHoloScratch(item)) && item.photoIndices.length > 0 &&
        ["minor", "moderate", "major"].includes(item.severity));
    if (findings.some(observedCrease)) return "damaged";
    if (findings.some(severeWear) || wear.some(item => item.severity === "major")) return "heavily-played";
    // Whitening the reading itself calls light, and rates minor, is light wear however many edges it touches.
    const light = (item: ConditionAssessment["findings"][number]) => item.severity === "minor" && /\b(?:light|slight|faint|minimal|tiny)(?:,? \w+){0,2} whiten/i.test(item.detail);
    if (distributedWear(findings) || wear.some(item => item.severity === "moderate" || item.area === "edges" && !light(item) &&
        affirmative(item.detail, /\b(?:several|multiple|many|both|all)\b.*\bwhiten\w*\b|\bwhiten\w*\b.*\b(?:several|multiple|many|both|all)\b/i) ||
        observedHoloScratch(item))) return "moderately-played";
    if (new Set(wear.map(item => item.area)).size > 1 || wear.some(item => item.area === "edges" && affirmative(item.detail, /\bwhiten\w*\b/i))) return "lightly-played";
    return wear.length || findings.some(item => item.severity === "trace") ? "near-mint" : "mint";
}
function withinFindings(reading: ConditionAssessment, usage: "grade" | "search"): ConditionAssessment {
    if (typeof reading.grade !== "number" && reading.condition !== "mint" && !reading.findings.some(observedCrease)) return reading;
    // A face-level wear note may be the only description of a defect. Apply
    // a maximum once, without counting it again as a separate wear area.
    const faceWear = usage === "search" ? reading.findings.filter(f =>
        (f.area === "front" || f.area === "back") && f.photoIndices.length > 0) : [];
    const ceiling = Math.min(findingsCeiling(reading.findings),
        faceWear.some(f => f.severity === "moderate") ? 6 : faceWear.some(f => f.severity === "minor") ? 8 : 10);
    const grade = typeof reading.grade === "number" ? Math.min(reading.grade, ceiling) : null;
    const cgcGrade = typeof reading.cgcGrade === "number" ? Math.min(reading.cgcGrade, ceiling === 3 ? 3 : ceiling + 0.5) : undefined;
    const capped = conditionFromFindings(reading.findings);
    let condition = reading.condition && CONDITION_LABELS.indexOf(reading.condition) > CONDITION_LABELS.indexOf(capped) ? reading.condition : capped;
    // Find uses estimated PSA bands only after applying wear ceilings. A
    // contradictory serious finding must never become a premium search result.
    if (usage === "search" && grade !== null) {
        if (grade >= NEAR_MINT_FROM && !["mint", "near-mint", "lightly-played"].includes(condition)) {
            return { ...reading, condition: null, grade: null, confidence: "low",
                ...(Object.hasOwn(reading, "cgcGrade") && { cgcGrade: null }) };
        }
        if (grade >= NEAR_MINT_FROM) condition = grade >= 9 ? "mint" : "near-mint";
        else if (condition === "near-mint" || condition === "mint") condition = "lightly-played";
    }
    if (condition === "mint" && (!reading.coverage.front || !reading.coverage.back || !reading.coverage.surface ||
        !["corners", "edges"].every(area => reading.findings.some(item => item.area === area && item.severity !== "unassessable")) ||
        reading.findings.some(item => ["front", "back"].includes(item.area) && ["minor", "moderate", "major"].includes(item.severity)))) {
        return { ...reading, condition: null, grade: null, confidence: "low",
            ...(Object.hasOwn(reading, "cgcGrade") && { cgcGrade: null }) };
    }
    // Remove only a conflicting conclusion. Retain the actual wear and
    // disclosure wording, including when reopening an already capped record.
    const summary = reading.summary.replace(
        /(^|[.!?;]\s+)(?:overall wear (?:is consistent with|supports)|the photos support) (?:an? )?(near[ -]mint|(?:lightly|moderately|heavily)[ -]played|mint|damaged) (?:card|condition|assessment)(?:;\s+([a-z])|[.!?]|$)/gi,
        (phrase, prefix: string, label: string, next?: string) => {
            if (label.toLowerCase().replace(" ", "-") === condition) return phrase;
            const boundary = prefix.startsWith(";") ? "." : prefix.trimEnd();
            return next ? boundary + (boundary ? " " : "") + next.toUpperCase() : boundary;
        },
    ).replace(
        /(?:\bThese (?:visible )?(?:defects|issues|findings|signs)\s+|\s+)supports? (?:an? )?(near[ -]mint|(?:lightly|moderately|heavily)[ -]played|mint|damaged) assessment(?: and (?:limit(?:ed)? (?:estimated )?grades))?(?:[.!?]|$)/gi,
        (phrase, label: string) => label.toLowerCase().replace(" ", "-") === condition
            ? phrase : /^\s/.test(phrase) ? "." : "",
    ).trim() || "Photo condition: " + condition.replaceAll("-", " ") + ".";
    return { ...reading, summary, grade, condition, ...(cgcGrade !== undefined && { cgcGrade }) };
}
