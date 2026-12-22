// Folds a third blind read, and a tiebreak where it was needed, into a card's judgment. Pure.
//
// The third read opened every full-size photo of the copies still in contention and graded
// them against the repo's PSA/CGC rubric. Where it picked another winner, or graded a
// contender differently, a separate reader compared just those copies on the disputed defect.
import { SHORT_TO_BAND, type CollectorJudgment, type CopyJudgment, type JudgmentConfidence, type ShortBand } from "./labels.ts";
import { bandRank } from "./winner-rule.ts";

export interface Tiebreak {
    /** Null when the photos cannot separate the copies. */
    winner: string | null;
    copies: { id: string; band: ShortBand | null; neverRecommend: boolean; observation: string }[];
    /** The visible difference that decided it, or what is missing when nothing could. */
    observation: string;
}

/** Copies only the third read ruled out, other than the contenders a tiebreak already covers. Each needs a second look. */
export function unconfirmedVetoes(judgment: CollectorJudgment, third: CollectorJudgment): { id: string; reason: string }[] {
    const known = new Set([...judgment.neverRecommend.map(row => row.id), ...disputedCopies(judgment, third)]);
    return third.neverRecommend.filter(row => !known.has(row.id));
}

export interface Settlement {
    aiReads: number;
    /** The best copy each read chose, in order: first, second (merged), third, tiebreak. */
    picks: { read: "first" | "second" | "third" | "tiebreak"; best: string | null }[];
    winnerChanged: boolean;
    /** Copies whose grade this step moved. */
    bands: { id: string; before: ShortBand | null; after: ShortBand | null }[];
    tiebreak: string | null;
    /** Why the card is still low confidence, when it is. */
    openReason: string | null;
}

/** Low confidence, a different winner between rounds, or a different grade on either round's winner. */
export function needsSettling(judgment: CollectorJudgment): boolean {
    const rounds = judgment.rounds;
    if (judgment.confidence === "low") return true;
    if (!rounds) return false;
    return rounds.outcome !== "same" || rounds.bands.some(row => row.first !== row.second && (row.id === judgment.best || row.id === rounds.firstBest));
}

/** The copies a tiebreak must compare, or none when the third read agrees on the winner and its grade. */
export function disputedCopies(judgment: CollectorJudgment, third: CollectorJudgment): string[] {
    const contenders = [...new Set([judgment.best, third.best].filter((id): id is string => !!id))];
    const band = (from: CollectorJudgment, id: string) => from.copies.find(copy => copy.id === id)?.band ?? null;
    const disputed = judgment.best !== third.best || contenders.some(id => band(judgment, id) !== band(third, id));
    if (!disputed) return [];
    // One contender with a disputed grade is compared with the third read's runner-up.
    return contenders.length > 1 ? contenders : [...contenders, ...third.top5.filter(id => !contenders.includes(id)).slice(0, 1)];
}

const versusSeller = (copy: CopyJudgment): CopyJudgment["vsSeller"] => {
    if (!copy.sellerClaim || !copy.band) return copy.sellerClaim ? copy.vsSeller : "unstated";
    const gap = bandRank(SHORT_TO_BAND[copy.sellerClaim]) - bandRank(SHORT_TO_BAND[copy.band]);
    return gap > 0 ? "overgraded" : gap < 0 ? "undergraded" : "accurate";
};

/** `checks` are second looks at copies only the third read ruled out. */
export function settle(judgment: CollectorJudgment, third: CollectorJudgment, tiebreak: Tiebreak | null, checks: Tiebreak["copies"] = []): CollectorJudgment {
    if (disputedCopies(judgment, third).length && !tiebreak) throw new Error("The third read disagrees and no tiebreak was recorded.");
    const unchecked = unconfirmedVetoes(judgment, third).filter(row => !checks.some(check => check.id === row.id));
    if (unchecked.length) throw new Error(`Only the third read ruled out ${unchecked.map(row => row.id).join(", ")} and nobody checked.`);
    const earlier = new Map(judgment.copies.map(copy => [copy.id, copy]));
    const decided = new Map([...checks, ...(tiebreak?.copies ?? [])].map(copy => [copy.id, copy]));
    const reasons = new Map(judgment.neverRecommend.map(row => [row.id, row.reason]));
    for (const row of third.neverRecommend) reasons.set(row.id, row.reason);
    // The tiebreak looked at the defect itself, so it can clear a contender or rule it out.
    for (const row of decided.values()) if (row.neverRecommend) reasons.set(row.id, row.observation); else reasons.delete(row.id);

    const seen = third.copies.map(copy => {
        const before = earlier.get(copy.id), ruling = decided.get(copy.id);
        const merged: CopyJudgment = { ...copy, band: ruling ? ruling.band : copy.band, sellerClaim: before?.sellerClaim ?? null, vsSeller: before?.vsSeller ?? "unstated",
            neverRecommend: reasons.has(copy.id), note: [copy.note, ruling ? `Second look: ${ruling.observation}` : ""].filter(Boolean).join(" ") };
        return { ...merged, vsSeller: versusSeller(merged) };
    });
    const seenIds = new Set(seen.map(copy => copy.id));
    // Letters always belong to the newest packet, the one the reason is written from.
    const copies = [...seen, ...judgment.copies.filter(copy => !seenIds.has(copy.id)).map(copy => ({ ...copy, letter: undefined }))];
    const allowed = (id: string) => !reasons.has(id);
    // An unsettled tiebreak keeps the copy more reads chose, and the earlier one when they are level.
    const votes = [judgment.rounds?.firstBest, judgment.best, third.best];
    const fallback = votes.filter(id => id === third.best).length > votes.filter(id => id === judgment.best).length ? third.best : judgment.best;
    const wanted = tiebreak ? tiebreak.winner ?? fallback : third.best;
    const order = [...new Set([wanted, ...third.top5, ...judgment.top5])].filter((id): id is string => !!id && allowed(id));
    const best = order[0] ?? null, winner = copies.find(copy => copy.id === best);

    const picks: Settlement["picks"] = [{ read: "first", best: judgment.rounds?.firstBest ?? judgment.best }, ...(judgment.rounds ? [{ read: "second" as const, best: judgment.best }] : []),
        { read: "third", best: third.best }, ...(tiebreak ? [{ read: "tiebreak" as const, best: tiebreak.winner }] : [])];
    const support = picks.filter(row => row.best === best).length, open = judgment.rounds?.stillUninspected ?? 0;
    const openReason = !best ? "No copy is acceptable." :
        tiebreak && !tiebreak.winner ? `The photos cannot separate the top copies: ${tiebreak.observation}` :
        support < 2 ? "Only one read chose this copy." :
        winner?.bandConfidence === "low" && !decided.get(best)?.band ? "The winner's photos do not show enough to be sure of its grade." : null;
    const unanimous = picks.every(row => row.best === best) && earlier.get(best ?? "")?.band === winner?.band;
    // High still needs every cheaper copy looked at, as in the second round.
    const confidence: JudgmentConfidence = openReason ? "low" : unanimous && !open ? "high" : "medium";
    return {
        ...third, best, top5: order.slice(0, 5), copies, confidence,
        acceptable: [...new Set([...(best ? [best] : []), ...third.acceptable, ...judgment.acceptable.filter(id => !seenIds.has(id))])].filter(allowed),
        overgraded: copies.filter(copy => copy.vsSeller === "overgraded").map(copy => copy.id), undergraded: copies.filter(copy => copy.vsSeller === "undergraded").map(copy => copy.id),
        neverRecommend: [...reasons].map(([id, reason]) => ({ id, reason })), reason: tiebreak ? `${third.reason} Tiebreak: ${tiebreak.observation}` : third.reason, rounds: judgment.rounds,
        settled: { aiReads: picks.length, picks, winnerChanged: best !== judgment.best, tiebreak: tiebreak?.observation ?? null, openReason,
            bands: seen.filter(copy => earlier.has(copy.id) && earlier.get(copy.id)!.band !== copy.band).map(copy => ({ id: copy.id, before: earlier.get(copy.id)!.band, after: copy.band })) },
    };
}
