import { plainText as norm } from "../../../shared/text.ts";
import { compareCardNumbers } from "../../../shared/card-number.ts";
import type { ListingReview } from "../../../shared/listing-review.ts";
import { GRADE_WORDS } from "./label-read.ts";
import { setKey } from "../../../shared/sets.ts";
import { readCache, writeCache } from "../../lib/cache.ts";
import { readBoundedText } from "../../lib/http.ts";
import { createSingleFlight } from "../../lib/single-flight.ts";
import { requireLiveProvider } from "../../lib/saved-provider-evidence.ts";

export const EDITION_LINES = ["printed", "blank", "unreadable"] as const;
export interface LabelView {
    photoIndex: number;
    text: string;
    certificate: string | null;
    editionLine?: typeof EDITION_LINES[number];
}
export interface CertRecord {
    number: string; grade: string; name: string; card: string; set: string; year: string; variety: string; checkedAt: string;
}
export function certDigits(value: unknown) {
    const digits = typeof value === "string" ? value.replace(/[\s-]/g, "") : "";
    return /^\d{6,12}$/.test(digits) && !/^0+$/.test(digits) ? digits : null;
}

const GRADED_LINE = new RegExp(String.raw`\b(?:${GRADE_WORDS})\+?\s+(?:10|[1-9](?:\.[05])?)\b`, "i");
export function parseLabelViews(input: unknown, count: number): LabelView[] | null {
    if (!Array.isArray(input) || input.length > 10) return null;
    const result: LabelView[] = [];
    for (const item of input) {
        if (!item || !Number.isInteger(item.photoIndex) || item.photoIndex < 1 || item.photoIndex > count || typeof item.text !== "string" || item.text.length > 360) return null;
        // A partial serial must never invalidate an otherwise usable grading label.
        const digits = certDigits(item.certificate);
        const certificate = digits && new RegExp("\\b" + [...digits].join("[\\s-]*") + "\\b").test(item.text) ? digits : null;
        if (item.editionLine !== undefined && !EDITION_LINES.includes(item.editionLine)) return null;
        const view: LabelView = { photoIndex: item.photoIndex, certificate, text: item.text.replace(/\s+/g, " ").trim(),
            ...(item.editionLine && { editionLine: item.editionLine }) };
        const index = result.findIndex(row => row.photoIndex === view.photoIndex), other = result[index];
        if (!other) { result.push(view); continue; }
        // One label written down in two pieces ("MINT 9 ..." and "PSA 12345678"). Two whole labels in one photo are two slabs.
        const [main, piece] = view.text.length > other.text.length ? [view, other] : [other, view];
        const text = `${main.text} ${piece.text}`.trim();
        if (text.length > 360 || view.certificate && other.certificate && view.certificate !== other.certificate ||
            GRADED_LINE.test(main.text) && GRADED_LINE.test(piece.text)) return null;
        const editionLine = [main, piece].find(row => row.editionLine === "printed")?.editionLine ?? main.editionLine;
        result[index] = { photoIndex: view.photoIndex, certificate: main.certificate ?? piece.certificate, text, ...(editionLine && { editionLine }) };
    }
    return result;
}

// This stores public certificate facts only. A lookup never includes the listing,
// requested grade, search description, buyer or destination.
export function parsePsaRecord(body: unknown, number: string): CertRecord | null {
    if (!body || typeof body !== "object") return null;
    const response = body as Record<string, unknown>;
    if (response.IsValidRequest !== true || response.ServerMessage !== "Request successful" ||
        !response.PSACert || typeof response.PSACert !== "object") return null;
    const cert = response.PSACert as Record<string, unknown>;
    const field = (key: string) => ["string", "number"].includes(typeof cert[key]) ? String(cert[key]).trim().slice(0, 160) : "";
    if (field("CertNumber") !== number || !field("CardGrade") || !field("Subject") || !field("CardNumber")) return null;
    return { number, grade: field("CardGrade"), card: field("CardNumber"), name: field("Subject"),
        set: field("Brand"), year: field("Year"), variety: [field("Variety"), field("GradeDescription"), field("Qualifier")].join(" ").trim(),
        checkedAt: new Date().toISOString() };
}

const shared = createSingleFlight();
let cooldown = 0;
export async function lookupPsa(number: string, signal?: AbortSignal): Promise<CertRecord | null> {
    if (certDigits(number) !== number || !process.env.PSA_API_TOKEN?.trim()) return null;
    signal?.throwIfAborted();
    const result = await shared("psa:" + number, async () => {
        const key = "psa:cert:v1:" + number;
        const cached = await readCache<CertRecord>(key, 24);
        if (cached?.number === number && [cached.grade, cached.card, cached.name, cached.set, cached.year, cached.variety, cached.checkedAt]
            .every(value => typeof value === "string")) return cached;
        if (cooldown > Date.now()) return null;
        signal?.throwIfAborted();
        requireLiveProvider("PSA");
        let record: CertRecord | null;
        try {
            const timeout = AbortSignal.timeout(4000);
            const res = await fetch("https://api.psacard.com/publicapi/cert/GetByCertNumber/" + number, {
                redirect: "error", signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
                headers: { Accept: "application/json", Authorization: "Bearer " + process.env.PSA_API_TOKEN!.trim() },
            });
            if (!res.ok) {
                if ([401, 403, 429, 500].includes(res.status)) cooldown = Date.now() + 60_000;
                return null;
            }
            record = parsePsaRecord(JSON.parse(await readBoundedText(res, 64_000)), number);
        } catch { return null; }
        if (record) await writeCache(key, record);
        return record;
    });
    signal?.throwIfAborted();
    return result;
}

function compareRecord(record: CertRecord, review: ListingReview): "conflict" | "matched" | "inconclusive" {
    const label = review.slabLabel!;
    const fact = (field: string) => review.resolvedIdentity?.find(item => item.field === field)?.value ?? "";
    const grade = record.grade.match(/(?:^|\s)(10|[1-9](?:\.[05])?)$/)?.[1];
    const card = compareCardNumbers(record.card, fact("number"));
    const name = norm(record.name).replace(/ (?:non holo|reverse holo|holo|holofoil)$/, "");
    const attributes = norm([record.set, record.name, record.variety, record.grade].join(" "));
    const base = setKey(fact("set")) === "base set";
    if (grade && Number(grade) !== Number(label.grade) || card === false ||
        /\b(?:oc|mc|mk|st|pd|altered|authentic only|autograph|qualifier)\b/.test(attributes) ||
        /\b(?:1st|first) edition\b/.test(attributes) && label.edition !== "first-edition" ||
        /\bshadowless\b/.test(attributes) && label.edition === "unlimited" ||
        /\b(?:japanese|german|italian|french|spanish|korean|portuguese|chinese)\b/.test(attributes) ||
        /\breverse (?:foil|holo)\b/.test(attributes) && label.finish !== "reverse-holo" ||
        /\bnon holo\b/.test(attributes) && label.finish !== "non-holo" ||
        /\bholo\b/.test(attributes) && !/\b(?:non|reverse) holo\b/.test(attributes) && label.finish !== "holo") return "conflict";
    const wanted = norm(fact("name"));
    // Substring matches are unsafe here (Mew and Mewtwo are different cards).
    if (name && wanted && name !== wanted) return "conflict";
    const game = norm(record.set) === "pokemon game";
    if (base && (record.year && !/^(?:1999|1999-2000)$/.test(record.year) ||
        /\b(?:base set 2|evolutions|celebrations|classic collection)\b/.test(attributes))) return "conflict";
    if (game && record.year === "1999" && !base && fact("set")) return "conflict";
    const sameSet = base && game ? record.year === "1999" : setKey(record.set) === setKey(fact("set"));
    if (!sameSet && record.set && fact("set")) return "inconclusive";
    return grade && card && name && sameSet && record.set ? "matched" : "inconclusive";
}

export async function checkCertificate(review: ListingReview, views: LabelView[], aspects: Record<string, string>,
    lookup: typeof lookupPsa, signal?: AbortSignal) {
    const label = review.slabLabel;
    if (!label) return;
    const seen = [...new Set(views.flatMap(view => view.certificate ? [view.certificate] : []))];
    const seller = certDigits(Object.entries(aspects).find(([field]) => /^(cert|certification) (number|no|#)$/i.test(field))?.[1]);
    const number = seen[0] ?? seller;
    if (!number) return;
    const cert: NonNullable<ListingReview["certificate"]> = { number, source: seen.length ? "photo" : "seller", status: "unavailable" };
    review.certificate = cert;
    if (seen.length > 1) {
        cert.status = "conflict";
        return "The seller photos show different certificate numbers.";
    }
    const warn = (message: string) => {
        review.remainingQuestions = review.warnings = [...new Set([message, ...(review.remainingQuestions ?? review.warnings)])];
    };
    if (seller && seller !== number) {
        warn("The seller entered a different certificate number. Check the number shown in the photos before buying.");
    }
    if (!review.eligibleForComparison || label.grader !== "PSA") return;
    const record = await lookup(number, signal);
    signal?.throwIfAborted();
    if (!record || record.number !== number) return;
    cert.checkedAt = record.checkedAt;
    cert.status = compareRecord(record, review);
    if (cert.status === "conflict" && cert.source === "seller") {
        cert.status = "inconclusive";
        warn("The seller’s certificate number leads to a different PSA record. Confirm the number on the holder before buying.");
    }
    if (cert.status === "conflict") return "The PSA record disagrees with the card or grade in this listing.";
}
