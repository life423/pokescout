import type { ReactNode } from "react";
import type { Cents } from "../../../../shared/calculators/costs.ts";
import type { CardFlips, FlipCard, FlipSettings } from "../../../../shared/calculators/market.ts";
import { SlabLabel } from "../SlabLabel";
import { dollars, wait, wholePercent } from "./format.ts";
import styles from "./Flips.module.css";

const ICONS = {
    search: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></>,
    sliders: <><path d="M4 7h9M19 7h1M4 17h1M11 17h9" /><circle cx="16" cy="7" r="2.5" /><circle cx="8" cy="17" r="2.5" /></>,
    next: <path d="m9 6 6 6-6 6" />,
    back: <path d="m15 6-6 6 6 6" />,
};
export function Icon({ name, size = 20 }: { name: keyof typeof ICONS; size?: number }) {
    return <svg className={styles.icon} width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">{ICONS[name]}</svg>;
}

export function Condition({ card }: { card: FlipCard }) {
    return card.condition.kind === "graded" ? <SlabLabel grader={card.condition.grader} grade={card.condition.grade} size="sm" />
        : <span className={styles.condition}>{card.condition.label}</span>;
}

/** Decorative: the card's name is always beside it. */
export function Art({ card, className }: { card: FlipCard; className?: string }) {
    return <span className={[styles.art, className].filter(Boolean).join(" ")} aria-hidden="true">
        {card.imageUrl && <img src={card.imageUrl} alt="" decoding="async" onError={event => { event.currentTarget.hidden = true; }} />}
    </span>;
}

export function Goals({ settings, onChange }: { settings: FlipSettings; onChange: () => void }) {
    const { minProfitCents, minReturn, sellWithinDays } = settings.targets;
    return <button type="button" className={styles.goals} onClick={onChange}>
        <Icon name="sliders" />
        <span>Make <b className={styles.gain}>{dollars(minProfitCents)}+</b> and <b className={styles.gain}>{wholePercent(minReturn)}+</b> in <b>{wait(sellWithinDays)}</b></span>
        <span className={styles.change}>Change</span>
    </button>;
}

export interface SplitAmounts { payCents: Cents; feeCents: Cents; shipOutCents: Cents; profitCents: number }
/** Where the resale money goes, with widths true to the cents. */
export function Split({ amounts, legend = false }: { amounts: SplitAmounts; legend?: boolean }) {
    const parts = [["pay", "You pay", amounts.payCents], ["fee", "eBay fee", amounts.feeCents], ["post", "Postage", amounts.shipOutCents], ["keep", "You make", amounts.profitCents]] as const;
    return <div className={styles.split} data-size={legend ? undefined : "large"}>
        <div className={styles.bar} aria-hidden="true">{parts.map(([part, , cents]) => cents > 0 && <i key={part} data-part={part} style={{ flexGrow: cents }} />)}</div>
        {legend && <dl>{parts.map(([part, label, cents]) => <div key={part}><dt><i data-part={part} aria-hidden="true" />{label}</dt><dd>{dollars(cents)}</dd></div>)}</dl>}
    </div>;
}

export function Estimated({ entry }: { entry: CardFlips }) {
    return entry.estimated ? <span className={styles.badge}>Estimated</span> : null;
}

export function EbayLink({ url, children = "View on eBay", quiet = false, label }: { url: string; children?: ReactNode; quiet?: boolean; label?: string }) {
    return <a className={quiet ? styles.secondary : styles.primary} href={url} target="_blank" rel="noopener noreferrer" aria-label={label}>{children}</a>;
}
