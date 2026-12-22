import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { priceAxis, railPosition, railState, seatRail, type CheckedPhoto, type RailListing } from "../search-progress-view.ts";
import styles from "./PriceRail.module.css";

// The price rail: every listing sits on a price axis as a hollow ring. Checked copies drop onto it at their delivered
// price, so the field takes shape while the search runs. Kept copies all look the same until the search finishes;
// only then does the chosen best deal get the mint crown. No winner is implied before every listing is checked.
const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: value % 1 ? 2 : 0 }).format(value);
/** Rail labels round to whole dollars from $100 up, so neighbouring labels stay short; the crown keeps the exact total. */
const railMoney = (value: number) => value >= 100 ? money(Math.round(value)) : money(value);
/** Room one kept copy needs, price label included, before its neighbour steps up a level. */
const LABEL_PX = 64, PHONE_LABEL_PX = 52, SHIPPING_LABEL_PX = 96;

export function PriceRail({ listings, photos, bestId, finished, remaining }: {
    listings: RailListing[]; photos: CheckedPhoto[]; bestId?: string | null; finished: boolean; remaining: number;
}) {
    const rail = useRef<HTMLDivElement>(null);
    const [width, setWidth] = useState(800);
    const axis = priceAxis(listings.map(listing => listing.price));
    const visible = axis.ticks.length > 0;
    useLayoutEffect(() => {
        const element = rail.current;
        if (!element) return;
        // A batch can start with no prices and therefore no rail element.
        // Measure the first real axis before painting its shipping labels.
        setWidth(element.getBoundingClientRect().width || 800);
        const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width || 800));
        observer.observe(element);
        return () => observer.disconnect();
    }, [visible]);
    // Seats hold while the search runs. A new rail width is a new layout, so they start over.
    const seats = useRef<{ width: number; levels: ReadonlyMap<string, number> }>({ width: 0, levels: new Map() });
    const byId = new Map(photos.map(photo => [photo.id, photo]));
    const points = listings.map(listing => ({ listing, photo: byId.get(listing.id), state: railState(byId.get(listing.id)), x: railPosition(listing.price, axis) }));
    const kept = points.filter(point => point.state === "kept");
    const hasUnquoted = listings.some(listing => !listing.delivered);
    const labelPx = width < 480 ? PHONE_LABEL_PX : LABEL_PX;
    // Shipping quotes come and go while the search runs, so the rail leaves room for that suffix at its ends throughout.
    const wideEnds = !finished || kept.some(point => !point.listing.delivered);
    // Copies with room keep a photo and price on a stem; in a crowded stretch the rest are kept points on the axis.
    // Phones get one row of photos: a second row would sit on the labels of the first.
    const rows = width < 480 ? 1 : 2, best = finished ? kept.find(point => point.listing.id === bestId) : undefined;
    const levels = seatRail(kept.filter(point => point !== best).map(({ listing, x }) => ({ id: listing.id, at: x * width,
        room: listing.delivered ? labelPx : SHIPPING_LABEL_PX })), rows, seats.current.width === width ? seats.current.levels : undefined);
    useLayoutEffect(() => { seats.current = { width, levels }; });
    if (!visible) return null;
    // The best deal stands above every row with its crown; neighbours its stem would cross become points.
    const levelOf = (point: typeof kept[number]) => point === best ? rows : best && Math.abs(point.x - best.x) * width < labelPx / 2 ? -1 : levels.get(point.listing.id)!;
    const crownPx = width < 480 ? 120 : 140;
    const crownShift = best ? Math.max(0, crownPx / 2 - best.x * width) - Math.max(0, crownPx / 2 - (1 - best.x) * width) : 0;
    const keptPrices = kept.map(point => point.listing.price).sort((a, b) => a - b);
    const summary = `Price rail: ${hasUnquoted ? "Some prices exclude unknown shipping. " : ""} ${listings.length} listings from ${money(axis.min)} to ${money(axis.max)}. ${kept.length} kept${keptPrices.length ? `, ${money(keptPrices[0]!)} to ${money(keptPrices.at(-1)!)}` : ""}.`
        + (best ? ` Best deal ${money(best.listing.price)}.` : "");
    return <section className={styles.section} aria-label="Price rail">
        <div className={styles.head}>
            <p className={styles.title}>Price rail <span>{hasUnquoted ? "· + ship means shipping is unknown" : "· delivered price before tax"}</span></p>
            {!finished && <p className={styles.status}>{remaining > 0 ? `No deal called yet · ${remaining.toLocaleString("en-US")} ${remaining === 1 ? "listing" : "listings"} still to check` : "No deal called until every listing is checked"}</p>}
            <p className={styles.legend} aria-hidden="true"><span className={styles.ring} /> listed {(!finished || points.some(p => p.state === "unsure")) && <><span className={styles.ring} data-state="unsure" /> unsure</>} <span className={styles.dot} /> kept <span className={styles.cross}>−</span> ruled out</p>
        </div>
        <div ref={rail} className={styles.rail} data-rows={rows} data-wide-ends={wideEnds || undefined} data-crowned={best ? true : undefined} role="img" aria-label={summary}>
            <span className={styles.axis} />
            {axis.ticks.map(tick => <span key={tick} className={styles.tick} style={{ left: `${railPosition(tick, axis) * 100}%` }}>{money(tick)}</span>)}
            {points.map(({ listing, photo, state, x }) => state !== "kept" && (state === "ruled-out"
                ? <span key={listing.id} className={styles.cross} style={{ left: `${x * 100}%` }} />
                : <span key={listing.id} className={styles.ring} data-state={state} data-look={photo?.look} style={{ left: `${x * 100}%` }} />))}
            {kept.map(point => {
                const { listing, photo, x } = point, crowned = point === best, level = levelOf(point), checking = photo?.verdict === "busy" || undefined;
                if (level === -1) return <span key={listing.id} data-kept-id={listing.id} data-checking={checking} className={styles.keptPoint} style={{ left: `${x * 100}%` }} />;
                const image = photo?.image || listing.image;
                return <span key={listing.id} data-kept-id={listing.id} className={styles.drop} data-best={crowned || undefined} data-checking={checking} style={{ left: `${x * 100}%`, "--level": level, zIndex: crowned ? 9 : 3 - level } as CSSProperties}>
                    {crowned ? <span className={styles.crown} style={{ translate: `${crownShift}px 0` }}>✓ Best deal {money(listing.price)}</span> : <span className={styles.price} data-unquoted={!listing.delivered || undefined}>{railMoney(listing.price)}{listing.delivered ? "" : " + ship"}</span>}
                    {image && <img src={image} alt="" width="30" height="42" decoding="async" referrerPolicy="no-referrer" />}
                    <span className={styles.stem} /><span className={styles.dot} />
                </span>;
            })}
        </div>
    </section>;
}
