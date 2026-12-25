import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { bestCards, cardFlips } from "../../../../shared/calculators/market.ts";
import type { HistoryEntry, PastCopy, PastSearch } from "../../../../shared/history.ts";
import { CONDITION_NAMES } from "../../../../shared/photo-grade.ts";
import type { EntryState } from "../../back.ts";
import { conditionNames } from "../find/search-fields.ts";
import type { SearchStart } from "../find/CardSearch.tsx";
import { GradeReasons } from "../grade/PhotoGrader.tsx";
import { EbayLink } from "../flips/parts.tsx";
import { readSettings } from "../flips/settings.ts";
import { EntryPhoto, KindTag } from "./parts.tsx";
import { openEntry, removeSearch, type Opened } from "./load.ts";
import { checkedText, count, price } from "./words.ts";
import styles from "./History.module.css";

/** The only ways out of an old result that look anything up again. */
export interface HistoryActions {
    find: (start: SearchStart) => void;
    value: (start: Pick<EntryState, "value" | "printing" | "target">) => void;
    flip: (query: string) => void;
    grade: () => void;
}
const cents = (dollars: number) => Math.round(dollars * 100);

export function OpenedEntry({ entry, focus, actions, onRemoved }: { entry: HistoryEntry; focus: boolean; actions: HistoryActions; onRemoved: () => void }) {
    const [opened, setOpened] = useState<Opened | "loading" | "error">("loading");
    const [attempt, setAttempt] = useState(0);
    const heading = useRef<HTMLHeadingElement>(null);
    useEffect(() => { if (focus) heading.current?.focus({ preventScroll: true }); }, []);
    useEffect(() => {
        const controller = new AbortController();
        setOpened("loading");
        openEntry(entry, controller.signal).then(result => { if (!controller.signal.aborted) setOpened(result); }, () => { if (!controller.signal.aborted) setOpened("error"); });
        return () => controller.abort();
    }, [entry.id, attempt]);
    return <article className={styles.panel} aria-labelledby="history-entry">
        <header className={styles.head}>
            <EntryPhoto entry={entry} className={styles.photo} />
            <div><KindTag kind={entry.kind} long /><h3 id="history-entry" ref={heading} tabIndex={-1}>{entry.name}</h3>{entry.detail && <p>{entry.detail}</p>}</div>
        </header>
        {opened === "loading" ? <div className={styles.loading} role="status"><span className={styles.hidden}>Opening…</span></div>
            : opened === "error" ? <div className={styles.message} role="alert"><p className={styles.messageTitle}>This one didn't open</p><p>Try again in a moment.</p><button type="button" onClick={() => setAttempt(n => n + 1)}>Try again</button></div>
            : opened.kind === "grade" ? <Grade entry={entry} result={opened.result} actions={actions} />
            : <><Search entry={entry} search={opened.details.search} expired={opened.details.listingsExpired} actions={actions} /><Remove id={entry.id} onRemoved={onRemoved} /></>}
    </article>;
}

function Checked({ at, verb, children, action, onAction }: { at: string; verb?: string; children?: ReactNode; action: string; onAction: () => void }) {
    return <div className={styles.checked}><div><p>{checkedText(at, verb)}</p>{children && <p>{children}</p>}</div><button type="button" onClick={onAction}>{action}</button></div>;
}
function Facts({ items }: { items: [label: string, value: string | null | undefined | false][] }) {
    const known = items.filter((item): item is [string, string] => Boolean(item[1]));
    // The first is what the search or grade came to; it stands out unless it came to nothing.
    return known.length ? <dl className={styles.facts}>{known.map(([label, value], index) => <div key={label} data-main={index === 0 && known[0] === items[0] || undefined}><dt>{label}</dt><dd>{value}</dd></div>)}</dl> : null;
}
const EXPIRED = "eBay listings are only shown for 6 hours, so this is the summary.";

function Search({ entry, search, expired, actions }: { entry: HistoryEntry; search: PastSearch; expired: boolean; actions: HistoryActions }) {
    switch (search.kind) {
        case "find": return <Find entry={entry} search={search} expired={expired} actions={actions} />;
        case "auctions": return <>
            <Checked at={entry.at} action="Search again" onAction={() => actions.find({ criteria: search.criteria, auctionHours: search.windowHours })}>Bids change by the minute, so the auctions aren't kept.</Checked>
            <Facts items={[["Auctions found", String(search.auctions)], ["Ending within", count(search.windowHours, "hour")]]} />
        </>;
        case "value": return <Value entry={entry} value={search.value} actions={actions} />;
        case "flip": return <Flip entry={entry} search={search} expired={expired} actions={actions} />;
    }
}

function Find({ entry, search: { criteria, searched, copies }, expired, actions }: { entry: HistoryEntry; search: Extract<PastSearch, { kind: "find" }>; expired: boolean; actions: HistoryActions }) {
    const result = entry.result.kind === "find" ? entry.result : null, { minPrice, maxPrice } = criteria;
    const range = minPrice != null && maxPrice != null ? `${price(cents(minPrice))} to ${price(cents(maxPrice))}` : minPrice != null ? `From ${price(cents(minPrice))}` : maxPrice != null ? `Up to ${price(cents(maxPrice))}` : null;
    return <>
        <Checked at={entry.at} action="Search again" onAction={() => actions.find({ criteria })}>
            {!result?.copies ? "No copy matched what you asked for." : expired ? EXPIRED : "These copies may have sold or changed price since."}</Checked>
        <Facts items={[["Best price, with shipping", result?.bestCents != null && price(result.bestCents)], ["Best copies shown", result?.copies ? String(result.copies) : null],
            ["Listings found", searched.toLocaleString("en-US")], ["Your price range", range]]} />
        {copies.length > 0 && <section className={styles.part}><h4>{copies.length === 1 ? "The best copy then" : `The ${copies.length} best copies then`}</h4>
            <ol className={styles.copies}>{copies.map((copy, index) => <Copy key={copy.itemId} rank={index + 1} copy={copy} />)}</ol></section>}
    </>;
}
function Listing({ rank, photo, title, detail, amount, note, url, label }: { rank: number; photo: ReactNode; title: string; detail: string | null; amount: string; note: string; url: string; label: string }) {
    return <li><span className={styles.rank} aria-hidden="true">{rank}</span>{photo}
        <span className={styles.copyWhat}><strong>{title}</strong>{detail && <span>{detail}</span>}</span>
        <span className={styles.copyPrice}><strong>{amount}</strong><span>{note}</span></span>
        <EbayLink quiet url={url} label={label} /></li>;
}
function Copy({ rank, copy }: { rank: number; copy: PastCopy }) {
    const condition = copy.condition && (conditionNames as Record<string, string>)[copy.condition];
    return <Listing rank={rank} photo={copy.imageUrl ? <img src={copy.imageUrl} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={event => { event.currentTarget.style.visibility = "hidden"; }} /> : <span />}
        title={copy.slab ?? condition ?? copy.title} detail={copy.slab || copy.psa === null ? null : `PSA ${copy.psa}, our photo grade`}
        amount={price(copy.totalCents)} note="with shipping" url={copy.url} label={`View on eBay: copy ${rank}, ${price(copy.totalCents)}`} />;
}

function Value({ entry, value, actions }: { entry: HistoryEntry; value: Extract<PastSearch, { kind: "value" }>["value"]; actions: HistoryActions }) {
    const { printing, target, estimate, tcgplayer, conditions, pokescout } = value, market = entry.result.kind === "value" ? entry.result.tcgplayerCents : null;
    const rows = conditions.flatMap(({ condition, price: sold }) => {
        const listed = tcgplayer.find(row => row.condition === condition)?.price ?? null;
        return condition === "any" || sold === null && listed === null ? [] : [{ condition, sold, listed }];
    });
    const amount = (dollars: number | null) => dollars === null ? "–" : price(cents(dollars));
    return <>
        <Checked at={entry.at} action="Check today's price" onAction={() => actions.value({ value: [printing.name, printing.set, printing.number].filter(Boolean).join(" "), target,
            printing: { ...printing, firstEdition: printing.edition === "first-edition" } })}>Prices may have moved since.</Checked>
        <Facts items={[["Pokescout price", pokescout && price(cents(pokescout.price))], ["eBay sales", estimate.price !== null && price(cents(estimate.price))], ["TCGplayer", market !== null && price(market)]]} />
        {rows.length > 0 && <table className={styles.table}><caption>Each condition that day</caption>
            <thead><tr><th scope="col">Condition</th><th scope="col">eBay sales</th><th scope="col">TCGplayer</th></tr></thead>
            <tbody>{rows.map(row => <tr key={row.condition}><th scope="row">{CONDITION_NAMES[row.condition]}</th><td>{amount(row.sold)}</td><td>{amount(row.listed)}</td></tr>)}</tbody></table>}
    </>;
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
        <Checked at={entry.at} verb="Graded" action={card ? "Check its value" : "Grade a card"} onAction={() => card ? actions.value({ value: card }) : actions.grade()}>Not an official PSA or CGC grade.</Checked>
        <Facts items={[["PSA", result.psa !== null && String(result.psa)], ["CGC", result.cgc !== null && String(result.cgc)], ["Condition", result.condition && CONDITION_NAMES[result.condition]]]} />
        <GradeReasons result={result} />
    </>;
}

/** Asks first, in place. Grades are deleted in My grades, because that removes the grade itself. */
function Remove({ id, onRemoved }: { id: string; onRemoved: () => void }) {
    const [state, setState] = useState<"idle" | "asking" | "removing" | "error">("idle");
    async function remove() {
        setState("removing");
        try { await removeSearch(id); onRemoved(); } catch { setState("error"); }
    }
    if (state === "idle") return <button type="button" className={styles.remove} onClick={() => setState("asking")}>Remove from recent cards</button>;
    return <div className={styles.ask} role="group" aria-label="Remove from recent cards">
        <p role={state === "error" ? "alert" : undefined}>{state === "error" ? "It couldn't be removed. Try again." : "Remove this search for good?"}</p>
        <button type="button" autoFocus onClick={() => setState("idle")}>Keep it</button>
        <button type="button" data-danger disabled={state === "removing"} onClick={() => void remove()}>{state === "removing" ? "Removing…" : "Remove"}</button>
    </div>;
}
