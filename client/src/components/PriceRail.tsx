import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { priceAxis, railPosition, railState, stemLevels, type CheckedPhoto, type RailListing } from "../search-progress-view.ts";
import styles from "./PriceRail.module.css";

// The price rail: every listing sits on a price axis as a hollow ring. Checked copies drop onto it at their delivered
// price, so the field takes shape while the search runs. Kept copies all look the same until the search finishes;
// only then does the chosen best deal get the mint crown. No winner is implied before every listing is checked.
const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: value % 1 ? 2 : 0 }).format(value);
/** Room one kept copy needs, price label included, before its neighbour steps up a level. */
const LABEL_PX = 64;

export function PriceRail({ listings, photos, bestId, finished, remaining }: {
    listings: RailListing[]; photos: CheckedPhoto[]; bestId?: string | null; finished: boolean; remaining: number;
}) {
    const rail = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(800);
    useLayoutEffect(() => {
        const element = rail.current;
        if (!element) return;
        const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width || 800));
        observer.observe(element);
        return () => observer.disconnect();
    }, []);
    const byId = new Map(photos.map(photo => [photo.id, photo]));
    const axis = priceAxis(listings.map(listing => listing.price));
    if (!axis.ticks.length) return null;
    const points = listings.map(listing => ({ listing, photo: byId.get(listing.id), state: railState(byId.get(listing.id)), x: railPosition(listing.price, axis) }));
    const labelPx = width < 480 ? 44 : LABEL_PX;
    const kept = points.filter(point => point.state === "kept");
    const levels = stemLevels(kept.map(point => point.x), labelPx / width, 2);
    // In a crowded stretch a copy keeps its photo and drops its price label, which returns on hover.
    const tight = kept.map((point, index) => kept.some((other, at) => at !== index && levels[at] === levels[index] && Math.abs(other.x - point.x) * width < labelPx));
    const best = finished ? kept.find(point => point.listing.id === bestId) : undefined;
    const keptPrices = kept.map(point => point.listing.price).sort((a, b) => a - b);
    const summary = `Price rail: ${listings.length} listings from ${money(axis.min)} to ${money(axis.max)}. ${kept.length} kept${keptPrices.length ? `, ${money(keptPrices[0]!)} to ${money(keptPrices.at(-1)!)}` : ""}.`
        + (best ? ` Best deal ${money(best.listing.price)}.` : "");
    return <section className={styles.section} aria-label="Price rail">
        <div className={styles.head}>
            <p className={styles.title}>Price rail <span>· delivered price before tax</span></p>
            {!finished && <p className={styles.status}>{remaining > 0 ? `No deal called yet · ${remaining.toLocaleString("en-US")} ${remaining === 1 ? "listing" : "listings"} still to check` : "No deal called until every listing is checked"}</p>}
            <p className={styles.legend} aria-hidden="true"><span className={styles.ring} /> listed <span className={styles.dot} /> kept <span className={styles.cross}>✕</span> ruled out</p>
        </div>
        <div ref={rail} className={styles.rail} role="img" aria-label={summary}>
            <span className={styles.axis} />
            {axis.ticks.map(tick => <span key={tick} className={styles.tick} style={{ left: `${railPosition(tick, axis) * 100}%` }}>{money(tick)}</span>)}
            {points.map(({ listing, state, x }) => state !== "kept" && (state === "ruled-out"
                ? <span key={listing.id} className={styles.cross} style={{ left: `${x * 100}%` }} />
                : <span key={listing.id} className={styles.ring} data-state={state} style={{ left: `${x * 100}%` }} />))}
            {kept.map(({ listing, x }, index) => {
                const crowned = best?.listing.id === listing.id;
                return <span key={listing.id} className={styles.drop} data-best={crowned || undefined} data-tight={tight[index] && !crowned || undefined} style={{ left: `${x * 100}%`, "--level": levels[index], zIndex: crowned ? 9 : 3 - levels[index]! } as CSSProperties}>
                    {crowned ? <span className={styles.crown}>✓ Best deal {money(listing.price)}</span> : <span className={styles.price}>{money(listing.price)}{listing.delivered ? "" : " + ship"}</span>}
                    {listing.image && <img src={listing.image} alt="" width="30" height="42" loading="lazy" decoding="async" referrerPolicy="no-referrer" />}
                    <span className={styles.stem} /><span className={styles.dot} />
                </span>;
            })}
        </div>
    </section>;
}
