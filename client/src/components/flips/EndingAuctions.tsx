import { useEffect, useState } from "react";
import { AUCTION_HOURS } from "../../../../shared/flips.ts";
import { mostToPay, purchaseCost, saleProceeds, type Flip } from "../../../../shared/calculators/flip.ts";
import { isFlip, kindOf, type CardFlips, type FlipListing, type FlipMarket, type FlipSettings } from "../../../../shared/calculators/market.ts";
import { dollars, timeLeft } from "./format.ts";
import { Checked, More, type Continue } from "./FlipResults.tsx";
import { Art, Condition, EbayLink, Estimated } from "./parts.tsx";
import styles from "./Flips.module.css";

type Ending = FlipListing & { auction: NonNullable<FlipListing["auction"]> };
interface Row { entry: CardFlips; flip: Flip; listing: Ending }

/** Every auction still running with its bid under the limit, the first to end on top. */
export function endingRows(entries: readonly CardFlips[], now: number): Row[] {
    return entries.flatMap(entry => entry.flips.filter(isFlip).flatMap(flip => {
        const listing = entry.card.listings.find(({ itemId }) => itemId === flip.copy.itemId)!;
        return listing.auction && Date.parse(listing.auction.endsAt) > now ? [{ entry, flip, listing: listing as Ending }] : [];
    })).sort((a, b) => Date.parse(a.listing.auction.endsAt) - Date.parse(b.listing.auction.endsAt));
}

/** Auctions to bid on, each with the most to bid. The app never bids: the button opens the auction on eBay. */
export function EndingAuctions({ market, entries, settings, ...carryOn }: { market: FlipMarket; entries: CardFlips[]; settings: FlipSettings } & Continue) {
    const [now, setNow] = useState(Date.now);
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 30_000);
        return () => clearInterval(timer);
    }, []);
    const rows = endingRows(entries, now);
    return <>
        <Checked market={market} title={rows.length ? `${rows.length} auction${rows.length === 1 ? "" : "s"} to bid on` : "No auctions to bid on right now"} onAgain={carryOn.onAgain} />
        <p className={`${styles.lead} ${styles.auctionLead}`}>{rows.length ? "Bids usually jump at the end. If one goes past your most to bid, let it go."
            : `No fast-selling card checked has an auction ending in the next ${AUCTION_HOURS} hours that's still cheap enough to flip.`}</p>
        {rows.length > 0 && <ol className={styles.auctions}>{rows.map((row, index) => <Auction key={row.listing.itemId} row={row} first={!index} settings={settings} now={now} />)}</ol>}
        <More coverage={market.coverage} {...carryOn} />
    </>;
}

function Auction({ row: { entry, flip, listing: { auction, itemCents, url } }, settings: { costs, targets }, now, first }: { row: Row; /** The first to end has the main button. */ first: boolean; settings: FlipSettings; now: number }) {
    const { card } = entry, most = flip.mostToPayCents!, { shippingCents, importCents } = flip.purchase;
    const { keepCents } = saleProceeds(card.resale!.cents, kindOf(card), costs), breakEven = mostToPay(keepCents, shippingCents, importCents, costs, { ...targets, minProfitCents: 0, minReturn: 0 })!;
    const profit = keepCents - purchaseCost(most, shippingCents, importCents, costs).totalCents;
    const left = Date.parse(auction.endsAt) - now;
    return <li className={styles.auction}>
        <Art card={card} />
        <div className={styles.who}>
            <b>{card.name}</b>
            <span>{card.set} · {card.number} <Condition card={card} /></span>
            <span className={styles.ends} data-soon={left < 3_600_000 || undefined}>Ends in {timeLeft(left)}</span>
        </div>
        <dl className={styles.bids}>
            <div data-most><dt>Bid up to</dt><dd><b>{dollars(most)}</b><span>{shippingCents ? `plus ${dollars(shippingCents)} shipping${flip.shippingAssumed ? ", our guess" : ""}` : "free shipping"}</span><span>break even at {dollars(breakEven)}</span></dd></div>
            <div><dt>Current bid</dt><dd><b>{dollars(itemCents)}</b><span>{auction.bids ? `${auction.bids} bid${auction.bids === 1 ? "" : "s"}` : "no bids yet"}</span></dd></div>
            <div><dt>Resells for</dt><dd><b>{dollars(card.resale!.cents)}</b><span>{entry.estimated ? <Estimated entry={entry} /> : `${card.resale!.sales} sales`}</span></dd></div>
            <div data-profit><dt>You make</dt><dd><b>{dollars(profit)}</b><span>if you pay that</span></dd></div>
        </dl>
        <EbayLink url={url} quiet={!first} label={`View the ${card.name} auction on eBay`}>View auction</EbayLink>
    </li>;
}
