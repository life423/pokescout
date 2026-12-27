import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { bestCards, cardFlips } from "../../../../shared/calculators/market.ts";
import type { HistoryEntry, PastSearch } from "../../../../shared/history.ts";
import { conditionName } from "../../../../shared/photo-grade.ts";
import { PHOTO_GRADES_SHOWN } from "../../../../shared/photo-grades.ts";
import type { EntryState } from "../../back.ts";
import type { SearchStart } from "../find/CardSearch.tsx";
import { GradeReasons } from "../grade/PhotoGrader.tsx";
import { EbayLink } from "../flips/parts.tsx";
import { readSettings } from "../flips/settings.ts";
import { EntryPhoto, KindTag } from "./parts.tsx";
import { PutAwayButtons } from "../put-away/SwipeRow.tsx";
import type { PutAwayActions } from "../put-away/usePutAway.tsx";
import { CardLine } from "./CardLine.tsx";
import { lookups } from "./deals.ts";
import { openEntry, type Opened } from "./load.ts";
import { checkedText, count, price, type Left } from "./words.ts";
import { useBackOnline } from "../../back-online.ts";
import styles from "./History.module.css";

/** The only ways out of an old result that look anything up again. */
export interface HistoryActions {
    find: (start: SearchStart) => void;
    value: (start: Pick<EntryState, "value" | "printing" | "target">) => void;
    flip: (query: string) => void;
    grade: () => void;
}

export function OpenedEntry({ entry, focus, actions, away, onLeft }: { entry: HistoryEntry; focus: boolean; actions: HistoryActions; away: PutAwayActions; onLeft: (id: string, left: Left) => void }) {
    const heading = useRef<HTMLHeadingElement>(null), { find, value } = lookups(entry), card = Boolean(find || value), { detail } = find ?? entry;
    useEffect(() => { if (focus) heading.current?.focus({ preventScroll: true }); }, []);
    return <article className={styles.panel} aria-labelledby="history-entry">
        <header className={styles.head}>
            <EntryPhoto entry={entry} className={styles.photo} />
            <div>{!card && <KindTag kind={entry.kind} long />}<h3 id="history-entry" ref={heading} tabIndex={-1}>{entry.name}</h3>{detail && <p>{detail}</p>}{!card && entry.limits && <p>{entry.limits}</p>}</div>
        </header>
        {card ? <CardLine entry={entry} actions={actions} onLeft={onLeft} /> : <Alone entry={entry} actions={actions} />}
        <PutAwayButtons item={entry} away={away} className={styles.put} />
    </article>;
}

/** An auction search, a flip or a grade, as it was. */
function Alone({ entry, actions }: { entry: HistoryEntry; actions: HistoryActions }) {
    const [opened, setOpened] = useState<Opened | "loading" | "error">("loading");
    const [attempt, setAttempt] = useState(0);
    useEffect(() => {
        const controller = new AbortController();
        setOpened("loading");
        openEntry(entry, controller.signal).then(result => { if (!controller.signal.aborted) setOpened(result); }, () => { if (!controller.signal.aborted) setOpened("error"); });
        return () => controller.abort();
    }, [entry.id, attempt]);
    useBackOnline(opened === "error", () => setAttempt(n => n + 1));
    if (opened === "loading") return <div className={styles.loading} role="status"><span className={styles.hidden}>Opening…</span></div>;
    if (opened === "error") return <div className={styles.message} role="alert"><p className={styles.messageTitle}>This one didn't open</p><p>It's still saved. Check your connection and try again.</p><button type="button" onClick={() => setAttempt(n => n + 1)}>Try again</button></div>;
    return opened.kind === "grade" ? <Grade entry={entry} result={opened.result} actions={actions} /> : <Search entry={entry} search={opened.details.search} expired={opened.details.listingsExpired} actions={actions} />;
}

function Checked({ at, verb, children, action, onAction }: { at: string; verb?: string; children?: ReactNode; action: string; onAction: () => void }) {
    return <div className={styles.checked}><div><p>{checkedText(at, verb)}</p>{children && <p>{children}</p>}</div><button type="button" onClick={onAction}>{action}</button></div>;
}
function Facts({ items }: { items: [label: string, value: string | null | undefined | false][] }) {
    const known = items.filter((item): item is [string, string] => Boolean(item[1]));
    // The first is what the search or grade came to; it stands out unless it came to nothing.
    return known.length ? <dl className={styles.facts}>{known.map(([label, value], index) => <div key={label} data-main={index === 0 && known[0] === items[0] || undefined}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> : null;
}
/** For one saved without its window. */
const AUCTION_HOURS = 10;
const EXPIRED = "eBay listings are only shown for 6 hours, so this is the summary.";

function Search({ entry, search, expired, actions }: { entry: HistoryEntry; search: PastSearch; expired: boolean; actions: HistoryActions }) {
    switch (search.kind) {
        case "auctions": return <>
            <Checked at={entry.at} action="Search again" onAction={() => actions.find({ criteria: search.criteria, auctionHours: search.windowHours ?? AUCTION_HOURS })}>Bids change by the minute, so the auctions aren't kept.</Checked>
            <Facts items={[["Auctions found", String(search.auctions)], ["Ending within", search.windowHours ? count(search.windowHours, "hour") : null]]} />
        </>;
        case "unfinished": return <Checked at={entry.at} verb="Tried" action={search.refused ? "Change the words" : "Try again"} onAction={() => actions.find({ criteria: search.criteria, ...(search.refused && { hold: true }) })}>{search.reason}</Checked>;
        case "flip": return <Flip entry={entry} search={search} expired={expired} actions={actions} />;
        // One card's page shows these (CardLine.tsx).
        case "find": case "value": return null;
    }
}

function Listing({ rank, photo, title, detail, amount, note, url, label }: { rank: number; photo: ReactNode; title: string; detail: string | null; amount: string; note: string; url: string; label: string }) {
    return <li><span className={styles.rank} aria-hidden="true">{rank}</span>{photo}
        <span className={styles.copyWhat}><strong>{title}</strong>{detail && <span>{detail}</span>}</span>
        <span className={styles.copyPrice}><strong>{amount}</strong><span>{note}</span></span>
        <EbayLink quiet url={url} label={label} /></li>;
}
function Flip({ entry, search: { query, market }, expired, actions }: { entry: HistoryEntry; search: Extract<PastSearch, { kind: "flip" }>; expired: boolean; actions: HistoryActions }) {
    const result = entry.result.kind === "flip" ? entry.result : null;
    const flips = useMemo(() => { const settings = readSettings(); return bestCards(market.cards.map(card => cardFlips(card, settings))); }, [market]);
    const priced = market.cards.filter(card => card.resale);
    const name = (card: typeof market.cards[number]) => [card.set, card.number, card.condition.kind === "raw" ? card.condition.label : `${card.condition.grader} ${card.condition.grade}`].filter(Boolean).join(" · ");
    return <>
        <Checked at={entry.at} action="Search again" onAction={() => actions.flip(query)}>
            {!result?.flips ? "Nothing met your goals that time." : expired ? EXPIRED : "These copies may have sold or changed price since."}</Checked>
        <Facts items={[["Best profit", result?.bestProfitCents != null && `+${price(result.bestProfitCents)}`], ["Flips found", String(result?.flips ?? 0)], ["Cards looked at", String(market.checked ?? market.cards.length)]]} />
        {flips.length > 0 && <section className={styles.part}><h4>{flips.length === 1 ? "The flip that meets your goals" : `The ${flips.length} flips that meet your goals`}</h4>
            <ol className={styles.copies}>{flips.map(({ card, best }, index) => <Listing key={best!.copy.itemId} rank={index + 1} photo={card.imageUrl ? <img src={card.imageUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" /> : <span />}
                title={card.name} detail={name(card)} amount={`+${price(best!.profitAtOfferCents ?? best!.profitCents)}`} note={best!.profitAtOfferCents ? "with an offer" : `for ${price(best!.copy.itemCents + (best!.copy.shippingCents ?? 0))}`}
                url={card.listings.find(listing => listing.itemId === best!.copy.itemId)!.url} label={`View on eBay: ${card.name}`} />)}</ol></section>}
        {!flips.length && priced.length > 0 && <table className={styles.table}><caption>What these cards resold for then</caption>
            <thead><tr><th scope="col">Card</th><th scope="col">Resells for</th></tr></thead>
            <tbody>{priced.map(card => <tr key={card.id}><th scope="row">{card.name}<span>{name(card)}</span></th><td>{price(card.resale!.cents)}</td></tr>)}</tbody></table>}
    </>;
}

function Grade({ entry, result, actions }: { entry: HistoryEntry; result: Extract<Opened, { kind: "grade" }>["result"]; actions: HistoryActions }) {
    const card = result.card?.name ? [result.card.name, result.card.set, result.card.number].filter(Boolean).join(" ") : null;
    return <>
        <Checked at={entry.at} verb="Graded" action={card ? "Check its value" : "Grade a card"} onAction={() => card ? actions.value({ value: card }) : actions.grade()}>{PHOTO_GRADES_SHOWN && "Not an official PSA or CGC grade."}</Checked>
        <Facts items={[...PHOTO_GRADES_SHOWN ? [["PSA", result.psa !== null && String(result.psa)], ["CGC", result.cgc !== null && String(result.cgc)]] as [string, string | false][] : [], ["Condition", conditionName(result)]]} />
        <GradeReasons result={result} />
    </>;
}
