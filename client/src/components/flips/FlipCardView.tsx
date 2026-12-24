import { useId, useState, type CSSProperties } from "react";
import type { Cents } from "../../../../shared/calculators/costs.ts";
import { meetsTargets, planned, purchaseCost, saleProceeds, type Flip } from "../../../../shared/calculators/flip.ts";
import { isFlip, kindOf, type CardFlips, type FlipSettings } from "../../../../shared/calculators/market.ts";
import { days, dollars, exact, parseDollars, percent, signed, wait, wholePercent } from "./format.ts";
import { Art, Condition, EbayLink, Estimated, Icon, Split } from "./parts.tsx";
import styles from "./Flips.module.css";

const STEP = 50;

/** One card: the most to pay, what it resells for, a price to try, where the money goes, and the copies for sale. */
export function FlipCardView({ entry, settings, backLabel, onBack, onGoals }: { entry: CardFlips; settings: FlipSettings; backLabel?: string; onBack: () => void; onGoals: () => void }) {
    const { card } = entry;
    return <div>
        {backLabel && <button type="button" className={styles.crumb} onClick={onBack}><Icon name="back" size={18} />{backLabel}</button>}
        <div className={styles.cardGrid}>
            <section className={styles.cardHead}>
                <Art card={card} />
                <div><h1 tabIndex={-1}>{card.name}</h1><p className={styles.sub}>{card.set} · {card.number} <Condition card={card} /></p></div>
            </section>
            {card.resale ? <Calculator entry={entry} settings={settings} onGoals={onGoals} />
                : <section className={styles.panel}><h3>No resale price yet</h3><p className={styles.note}>Either too few have sold lately in this condition, or no copy is cheap enough today to be a flip.</p></section>}
        </div>
    </div>;
}

function Calculator({ entry, settings, onGoals }: { entry: CardFlips; settings: FlipSettings; onGoals: () => void }) {
    const { card, flips, limitCents, breakEvenCents, room } = entry, resale = card.resale!, { costs, targets } = settings;
    const first = flips[0], start = first ? planned(first).payCents + first.purchase.shippingCents + first.purchase.importCents : limitCents ?? 0;
    const [payCents, setPayCents] = useState<Cents>(start);
    const [typed, setTyped] = useState<string | null>(null);
    const field = useId(), help = useId();

    const sale = saleProceeds(resale.cents, kindOf(card), costs), purchase = purchaseCost(payCents, 0, 0, costs);
    const cautious = saleProceeds(Math.floor(resale.cents * (1 - room)), kindOf(card), costs);
    const profitCents = sale.keepCents - purchase.totalCents, good = meetsTargets(cautious.keepCents, purchase.totalCents, targets);

    // The slider runs a little past both marks. A copy priced far outside them rests at an end instead of squeezing them together.
    const marks = [limitCents, breakEvenCents].filter(cents => cents !== null), bottom = Math.min(...marks), top = Math.max(...marks);
    const low = marks.length ? Math.floor(Math.max(bottom * 0.5, Math.min(bottom, start) * 0.8) / 100) * 100 : 0;
    const high = Math.max(low + 1000, Math.ceil((marks.length ? top : start) * 1.2 / 100) * 100);
    /** Where a mark sits along the track, or off its start when there isn't one. */
    const at = (cents: Cents | null) => cents === null ? -1 : Math.min(1, Math.max(0, (cents - low) / (high - low)));
    const pick = (cents: Cents) => { setPayCents(cents); setTyped(null); };
    const typedCents = typed === null ? payCents : parseDollars(typed);

    const cheaper = first?.cheaperCopies ?? 0, silent = card.unstatedCopies ?? 0;
    const worth = flips.filter(isFlip), over = flips.filter(f => !isFlip(f));
    const cheapest = over.length ? Math.min(...over.map(({ purchase }) => purchase.itemCents + purchase.shippingCents + purchase.importCents)) : null;
    return <>
        <section className={styles.panel} data-area="answers">
            <dl className={styles.answers}>
                <div><dt>Pay up to</dt><dd><b>{limitCents === null ? "None" : dollars(limitCents)}</b><span>{limitCents === null ? "no price meets your goals" : "with shipping"}</span></dd></div>
                <div><dt>Should resell for <Estimated entry={entry} /></dt><dd><b>{dollars(resale.cents)}</b><span>{resale.sales} eBay sale{resale.sales === 1 ? "" : "s"} in {resale.windowDays} days</span></dd></div>
                <div><dt>Sells in</dt><dd><b>{entry.daysToSell === null ? "Unknown" : days(entry.daysToSell)}</b><span>{cheaper ? `after ${cheaper} cheaper ${cheaper === 1 ? "copy" : "copies"}` : "at today's pace"}</span></dd></div>
            </dl>
            {limitCents !== null && <p className={styles.note}>At {dollars(limitCents)} you still meet your goals if it resells for {wholePercent(room)} less.</p>}
            {(resale.likelySales ?? 0) > 0 && <p className={styles.note}>The wait also counts about {resale.likelySales} more {resale.likelySales === 1 ? "sale" : "sales"} with no condition in the title.</p>}
            {silent > 0 && <p className={styles.note}>The wait doesn't count {silent} more {silent === 1 ? "copy" : "copies"} under {dollars(resale.cents)} with no condition in the title.</p>}
            <h3>Try a price</h3>
            <div className={styles.try}>
                <label className={styles.priceField} htmlFor={field}><span>If you pay, with shipping</span>
                    <input id={field} inputMode="decimal" autoComplete="off" value={typed ?? dollars(payCents)} aria-invalid={typedCents === null || undefined} aria-describedby={typedCents === null ? help : undefined}
                        onFocus={event => event.currentTarget.select()}
                        onChange={event => { setTyped(event.target.value); const cents = parseDollars(event.target.value); if (cents !== null) setPayCents(cents); }}
                        onBlur={() => setTyped(null)} />
                </label>
                <p className={styles.outcome} data-tone={good ? "good" : profitCents < 0 ? "loss" : undefined} aria-live="polite">
                    <b>{profitCents < 0 ? "You lose" : "You make"} {dollars(Math.abs(profitCents))}</b>
                    <span>{profitCents < 0 ? "Costs more than it brings in" : `${wholePercent(purchase.totalCents ? profitCents / purchase.totalCents : 0)} return${good ? "" : ", under your goals"}`}</span>
                </p>
            </div>
            {typedCents === null && <p id={help} className={styles.fieldError}>Enter a price like 57.50.</p>}
            <div className={styles.slider} data-bare={!marks.length || undefined} style={{ "--limit": at(limitCents), "--even": at(breakEvenCents) } as CSSProperties}>
                <input type="range" aria-label="Price to try" min={low} max={high} step={STEP} value={Math.min(high, Math.max(low, payCents))} aria-valuetext={dollars(payCents)} onChange={event => pick(Number(event.target.value))} />
                {limitCents !== null && <button type="button" className={styles.tick} data-mark="limit" onClick={() => pick(limitCents)}>Pay up to<b>{dollars(limitCents)}</b></button>}
                {breakEvenCents !== null && <button type="button" className={styles.tick} data-mark="even" onClick={() => pick(breakEvenCents)}>No profit<b>{dollars(breakEvenCents)}</b></button>}
            </div>
        </section>
        <section className={styles.panel} data-area="money">
            <h3>Where the {dollars(resale.cents)} goes</h3>
            <Split amounts={{ payCents: purchase.totalCents, feeCents: sale.feeCents, shipOutCents: sale.shipOutCents, profitCents }} />
            <dl className={styles.lines}>
                <div><dt><i data-part="pay" />Card and shipping</dt><dd>{exact(payCents)}</dd></div>
                <div><dt><i data-part="pay" />Sales tax you pay ({percent(costs.purchaseTaxRate)})</dt><dd>{exact(purchase.taxCents)}</dd></div>
                <div><dt><i data-part="fee" />eBay fee</dt><dd>{exact(sale.feeCents)}</dd></div>
                <div><dt><i data-part="post" />Postage and packing</dt><dd>{exact(sale.shipOutCents)}</dd></div>
                <div data-total><dt>{profitCents >= 0 && <i data-part="keep" />}{profitCents < 0 ? "You lose" : "You make"}</dt><dd>{exact(Math.abs(profitCents))}</dd></div>
            </dl>
            <button type="button" className={styles.link} onClick={onGoals}><Icon name="sliders" size={18} />Change your costs</button>
        </section>
        <section className={styles.panel} data-area="copies">
            <h3>{worth.length ? "Buy one now" : flips.length ? "No copy worth buying right now" : "None for sale right now"}</h3>
            {worth.length > 0 && <Copies entry={entry} flips={worth} />}
            {!worth.length && limitCents !== null && over[0]?.verdict !== "too-slow" && <p className={styles.note}>Worth buying if one is listed at {dollars(limitCents)} or less.{cheapest !== null && ` The cheapest is ${dollars(cheapest)}.`}</p>}
            {over.length > 0 && (worth.length > 0 || limitCents === null || over[0]!.verdict === "too-slow") && <p className={styles.note}>{leftOut(over, worth.length > 0, limitCents, targets)}</p>}
        </section>
    </>;
}

/** Why the other copies aren't listed: they'd lose money, miss the goals or sit too long, so they get no link. */
function leftOut(over: readonly Flip[], some: boolean, limitCents: Cents | null, { minProfitCents, minReturn, sellWithinDays }: FlipSettings["targets"]): string {
    if (limitCents === null) return `No price makes ${dollars(minProfitCents)} and ${wholePercent(minReturn)} on this card.`;
    const which = some ? `${over.length} more ${over.length === 1 ? "copy" : "copies"}` : over.length === 1 ? "The one copy for sale" : `The ${over.length} copies for sale`;
    return over[0]!.verdict === "too-slow" ? `${which} would likely take longer than ${wait(sellWithinDays)} to resell.` : `${which} ${over.length === 1 ? "isn't" : "aren't"} worth buying at today's prices.`;
}

function Copies({ entry, flips }: { entry: CardFlips; flips: Flip[] }) {
    const { card } = entry;
    return <ol className={styles.copies}>{flips.map((f, index) => {
        const { profitCents } = planned(f), offer = f.verdict === "offer", price = dollars(f.purchase.itemCents + f.purchase.shippingCents + f.purchase.importCents);
        return <li key={f.copy.itemId}>
            <Art card={card} />
            <p className={styles.who}><b>{price}{offer && <em>Offer {dollars(f.offer!.openCents)}</em>}</b>
                <span>{card.condition.kind === "graded" ? `${card.condition.grader} ${card.condition.grade}` : card.condition.label}, {f.shippingAssumed ? "shipping estimated" : f.purchase.shippingCents ? "shipping included" : "free shipping"}</span></p>
            <p className={styles.cell} data-profit><b>{signed(profitCents)}</b><small>{offer ? "at your offer" : "you make"}</small></p>
            <EbayLink url={card.listings.find(listing => listing.itemId === f.copy.itemId)!.url} quiet={index > 0} label={`View the ${price} copy on eBay`} />
        </li>;
    })}</ol>;
}
