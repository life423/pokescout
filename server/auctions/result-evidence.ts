import type { AuctionEvidence } from "../../shared/auctions/types.ts";
import type { CardSearchRequest } from "../../shared/card-search.ts";
import type { ListingReview } from "../../shared/listing-review.ts";
import type { CardValue } from "../../shared/market-value.ts";
import type { ConditionCode } from "../../shared/photo-grade.ts";
import type { ListingDetails } from "../ebay/listings.ts";
import { ESTIMATED_BELOW } from "../value/estimate.ts";

// Only known structured condition labels. A title, a seller note and free text
// such as "not lightly played" cannot establish a seller's selected category.
function sellerLabel(value: string | null): AuctionEvidence["sellerCondition"] {
    const text = value?.trim().toLowerCase() ?? "";
    if (text === "near mint or better") return "near-mint-or-better";
    if (/^(nm|near mint)$/.test(text)) return "near-mint";
    if (/^(lp|lightly played( \(excellent\))?)$/.test(text)) return "lightly-played";
    if (/^(mp|moderately played( \(very good\))?)$/.test(text)) return "moderately-played";
    if (/^(hp|heavily played( \(poor\))?)$/.test(text)) return "heavily-played";
    if (/^(dmg|damaged)$/.test(text)) return "damaged";
    return null;
}

export function observedBidCount(details: ListingDetails) {
    if (!Number.isSafeInteger(details.bids) || details.bids < 0) return null;
    return (details.bidCountKnown ?? details.bids > 0) ? details.bids : null;
}

/** The days a band's sales really cover. A busy card's saved sample holds its newest sales only, so it can
 * reach back days rather than the whole window. What it is missing is older than everything it holds. */
export function coveredDays(value: CardValue, windowDays: number | null | undefined) {
    if (!windowDays || windowDays <= 0) return null;
    if (value.salesCoverage?.complete !== false) return windowDays;
    const oldest = Math.min(...value.sales.map(sale => Date.parse(sale.soldOn)));
    const days = Math.ceil((Date.parse(value.checkedAt) - oldest) / 86_400_000);
    return Number.isFinite(days) ? Math.min(windowDays, Math.max(1, days)) : null;
}

/** What a read of a listing says about its bidding, and when it was read. */
export function bidEvidence(details: ListingDetails): Pick<AuctionEvidence, "quoteAt" | "bidCountKnown" | "hasCurrentBid" | "nextSource"> {
    const minimum = details.auctionBids?.minimumBid, nativeBid = details.auctionBids?.currentBid;
    const hasCurrentBid = typeof nativeBid === "number" && Number.isFinite(nativeBid) && nativeBid > 0;
    return {
        quoteAt: details.retrievedAt ?? null, bidCountKnown: observedBidCount(details) !== null, hasCurrentBid,
        nextSource: typeof minimum === "number" && Number.isFinite(minimum) && minimum > 0 ? "listing"
            : hasCurrentBid ? "calculated" : "unknown",
    };
}

/** Project only facts the current run already has. The photo assessment
 * may say Mint while the sales lookup uses the broader NM category. */
export function auctionEvidence(details: ListingDetails, review: ListingReview, criteria: Required<CardSearchRequest>,
    value: CardValue | null, matches: boolean, code: ConditionCode | null): AuctionEvidence {
    const raw = criteria.grader === "raw";
    const target = value?.target;
    const band = !matches || !value ? null : raw && target?.kind === "raw"
        ? value.conditions.find(row => row.condition === code)
        : !raw && target?.kind === "graded" && target.grader === criteria.grader && target.grade === criteria.grade &&
            !target.qualifier ? value.estimate : null;
    const label = review.slabLabel;
    const sameGrade = raw || !!(label && label.grader === criteria.grader && label.grade === criteria.grade &&
        label.finish === value?.printing.finish && label.edition === (value.printing.edition ?? "unlimited"));
    const supported = band && band.price && band.price > 0 && Number.isFinite(band.price) && band.estimated === false &&
        Number.isInteger(band.salesUsed) && band.salesUsed >= ESTIMATED_BELOW;
    const windowDays = value && band ? coveredDays(value, band.windowDays) : null;
    return {
        photoCondition: raw ? review.conditionAssessment?.condition ?? null : null,
        sellerCondition: raw ? sellerLabel(details.cardCondition) : null,
        ...bidEvidence(details),
        forecast: !value ? "unavailable" : !matches || !sameGrade ? "printing" : supported && !windowDays || !band && !raw ? "unavailable"
            : supported ? "supported" : "insufficient",
        salesUsed: band?.salesUsed ?? null, windowDays,
    };
}
