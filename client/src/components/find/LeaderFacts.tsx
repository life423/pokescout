import { copyLabel, money, type Copy, type Spot } from "./cards-to-beat.ts";
import { againstUsual, arrivalText, pinnedCopies, salesScale, type CopyTerms } from "./leader-facts.ts";
import type { RecentSales } from "../../../../shared/search-pipeline.ts";
import { fallBack } from "./listing-photo.ts";
import type { CSSProperties } from "react";
import { usePhone } from "../../phone";
import styles from "./LeaderFacts.module.css";

/** What helps decide on the copy in front. sales is undefined while they are being looked up and null when there are none to show. */
export interface LeaderAbout { sales: RecentSales | null | undefined; terms: (id: string) => CopyTerms | undefined }

/** Beside the leading copy of a one-spot search: what copies like it sell for, and what comes with buying this one. */
export function LeaderFacts({ about, spot, copies }: { about: LeaderAbout; spot: Spot; copies: Copy[] }) {
    const lead = copies[0]!, terms = about.terms(lead.id);
    const phone = usePhone();
    const facts = <>
        {about.sales !== null && <PriceCheck sales={about.sales} copies={copies} spot={spot} />}
        {terms && <Terms terms={terms} label={copyLabel(spot, lead)} alone={about.sales === null} />}
    </>;
    if (!phone) return facts;
    if (!terms && about.sales === null) return null;
    return <details className={styles.details}>
        <summary>{terms?.caseWarning && <span>Case scratches</span>}
            {about.sales === null ? "Seller details" : terms ? "Sales and seller details" : "Recent sales"}
        </summary>
        {facts}
    </details>;
}

function PriceCheck({ sales, copies, spot }: { sales: RecentSales | undefined; copies: Copy[]; spot: Spot }) {
    if (!sales) return <div className={styles.price} data-waiting="" role="status">
        <h6>Recent {spot.name} sales</h6><p>Looking up what they sold for</p><div className={styles.chart} aria-hidden="true"><i className={styles.axis} /></div>
    </div>;
    const lead = copies[0]!, scale = salesScale(sales, copies), at = (price: number) => `${scale(price).toFixed(2)}%`, gap = againstUsual(lead.price, sales.usual);
    return <div className={styles.price}>
        <h6>Recent {sales.label} sales</h6>
        <p>{gap.amount ? <><b>{gap.amount}</b> the usual price</> : "About the usual price"}</p>
        <div className={styles.chart} role="img" aria-label={`${sales.label} copies usually sell for ${money(sales.usual)}, from ${sales.count} sales in ${sales.days} days. This copy is ${money(lead.price)}.`}>
            <i className={styles.axis} />
            {sales.prices.map((price, index) => <i key={index} className={styles.dot} style={{ left: at(price) }} />)}
            <i className={styles.usual} style={{ left: at(sales.usual) }} />
            <span className={styles.usualText} style={{ "--at": at(sales.usual) } as CSSProperties}>Usually <b>{money(sales.usual)}</b> · {sales.count} sales in {sales.days} days</span>
            {pinnedCopies(copies, scale).map(copy => <span key={copy.id} className={styles.pin} data-lead={copy === lead || undefined} style={{ left: at(copy.price) }}>
                <img src={copy.image} alt="" decoding="async" referrerPolicy="no-referrer" onError={event => fallBack(event.currentTarget, copy.image)} />{money(copy.price)}
            </span>)}
        </div>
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
