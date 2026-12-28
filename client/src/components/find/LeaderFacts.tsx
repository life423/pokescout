import { copyLabel, money, type Copy, type Spot } from "./cards-to-beat.ts";
import { salesCaution } from "./price-context.ts";
import { arrivalText, pinnedCopies, salesScale, type CopyTerms } from "./leader-facts.ts";
import type { RecentSales } from "../../../../shared/search-pipeline.ts";
import { fallBack } from "./listing-photo.ts";
import { usePhone } from "../../phone";
import styles from "./LeaderFacts.module.css";

/** What helps decide on the copy in front. sales is undefined while they are being looked up and null when there are none to show. */
export interface LeaderAbout { salesFor: (id: string) => RecentSales | null | undefined; terms: (id: string) => CopyTerms | undefined }

/** Beside the leading copy of a one-spot search: what copies like it sell for, and what comes with buying this one. */
export function LeaderFacts({ about, spot, copies }: { about: LeaderAbout; spot: Spot; copies: Copy[] }) {
    const lead = copies[0]!, terms = about.terms(lead.id), sales = about.salesFor(lead.id);
    const phone = usePhone();
    const facts = <>
        {sales !== null && <PriceCheck sales={sales} copies={copies} spot={spot} />}
        {terms && <Terms terms={terms} label={copyLabel(spot, lead)} alone={sales === null} />}
    </>;
    if (!phone) return facts;
    if (!terms && sales === null) return null;
    return <details className={styles.details}>
        <summary>{terms?.caseWarning && <span>Case scratches</span>}
            {sales === null ? "Seller details" : terms ? "Sales and seller details" : "Recent sales"}
        </summary>
        {facts}
    </details>;
}

function PriceCheck({ sales, copies, spot }: { sales: RecentSales | undefined; copies: Copy[]; spot: Spot }) {
    if (!sales) return <div className={styles.price} data-waiting="" role="status">
        <h6>{spot.name} for sale</h6><p>Looking up what they sold for</p><div className={styles.chart} aria-hidden="true"><i className={styles.axis} /></div>
        <div className={styles.legend} aria-hidden="true">&nbsp;</div>
    </div>;
    const lead = copies[0]!, scale = salesScale(sales, copies), at = (price: number) => `${scale(price).toFixed(2)}%`;
    const caution = salesCaution(sales.count, sales.days, sales.lastSaleDays);
    const pins = pinnedCopies(copies, scale).sort((a, b) => a.price - b.price);
    // Share the available space while keeping each arrowhead at the exact asking price.
    const centers = pins.map((copy, index) => 0.36 * scale(copy.price) + 0.64 * (index + .5) * 100 / pins.length);
    const delivered = pins.every(copy => copy.delivered);
    // Stagger neighboring sales below the axis, preserving their exact price positions.
    const ends = [-Infinity, -Infinity, -Infinity];
    const dots = [...sales.prices].sort((a, b) => a - b).map(price => {
        const row = ends.indexOf(Math.min(...ends));
        const lane = scale(price) - ends[0] >= 4 ? 0 : scale(price) - ends[1] >= 4 ? 1 : row;
        ends[lane] = scale(price);
        return { price, lane };
    });
    const offers = pins.map(copy => money(copy.price) + (copy.delivered ? " delivered" : " plus shipping")).join(", ");
    return <div className={styles.price}>
        <h6>{sales.label} for sale{delivered && <span>Shipping included</span>}</h6>
        <p>Past sales estimate <b>{money(sales.usual)}</b></p>
        <div className={styles.chart} role="img" aria-label={`Listed at ${offers}. Estimated value ${money(sales.usual)}. ${sales.count} sales in ${sales.days} days.`}>
            <i className={styles.axis} />
            <svg className={styles.guides} viewBox="0 0 100 24" preserveAspectRatio="none" aria-hidden="true">
                {pins.map((copy, index) => <path key={copy.id} data-lead={copy === lead || undefined}
                    d={`M${centers[index]} 0 C${centers[index]} 10 ${scale(copy.price)} 6 ${scale(copy.price)} 20`} vectorEffect="non-scaling-stroke" />)}
            </svg>
            {pins.map(copy => <i key={copy.id} className={styles.arrow} data-lead={copy === lead || undefined} style={{ left: at(copy.price) }} />)}
            {pins.map((copy, index) => <span key={copy.id + ":" + centers[index]} className={styles.pin} data-lead={copy === lead || undefined} style={{ left: centers[index] + "%" }}>
                <img src={copy.image} alt="" decoding="async" referrerPolicy="no-referrer" onError={event => fallBack(event.currentTarget, copy.image)} />
                <span>{money(copy.price)}{!copy.delivered && "+"}</span>
            </span>)}
            {dots.map(({ price, lane }, index) => <i key={index} className={styles.dot} style={{ left: at(price), marginTop: lane * 9 }} />)}
            <i className={styles.usual} style={{ left: at(sales.usual) }} />
            <span className={styles.usualText} style={{ left: `clamp(3.5rem, ${at(sales.usual)}, 100% - 3.5rem)` }}>Est. <b>{money(sales.usual)}</b></span>
        </div>
        <div className={styles.legend}>{sales.count} sales in {sales.days} days{caution && " · " + caution}</div>
    </div>;
}

function Terms({ terms, label, alone }: { terms: CopyTerms; label: string; alone: boolean }) {
    const arrives = arrivalText(terms.arrives, new Date());
    const rows = [
        terms.shipping !== null && ["Shipping", terms.shipping === 0 ? "Free" : money(terms.shipping)],
        arrives && ["Arrives", arrives],
        terms.feedback !== null && ["Seller", `${terms.feedback}% positive${terms.feedbackScore === null ? "" : ` · ${terms.feedbackScore.toLocaleString("en-US")} feedback`}`],
        terms.returnDays !== undefined && ["Returns", terms.returnDays ? `${terms.returnDays} days` : "Not accepted"],
        // The pick below says the seller reported them.
        terms.caseWarning && ["Case", "Scratches"],
    ].filter(row => Array.isArray(row));
    return <div className={styles.terms} data-alone={alone || undefined}>
        <dl>{rows.map(([name, value]) => <div key={name}><dt>{name}</dt><dd data-warning={name === "Case" || undefined}>{value}</dd></div>)}</dl>
        <a href={terms.url} target="_blank" rel="noopener noreferrer" aria-label={label.replace("Open the listing", "See it on eBay")}>See it on eBay <span aria-hidden="true">↗</span></a>
    </div>;
}
