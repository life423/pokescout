import { useEffect, useRef, useState, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import { listingsShown, type HistoryEntry, type PastSearch } from "../../../../shared/history.ts";
import { targetLabel } from "../../../../shared/market-value.ts";
import { CONDITION_NAMES } from "../../../../shared/photo-grade.ts";
import { PHOTO_GRADES_SHOWN } from "../../../../shared/photo-grades.ts";
import { PAGE_ICONS } from "../../page-icons.tsx";
import { EmptyPhoto } from "../common/EmptyPhoto.tsx";
import { StatusIcon } from "../common/StatusIcon.tsx";
import { ConditionReport } from "../find/ConditionReport.tsx";
import { SellerPhotoGallery } from "../find/SellerPhotoGallery.tsx";
import { normalizedPhoto } from "../../../../shared/listing-evidence.ts";
import { EbayLink } from "../flips/parts.tsx";
import { conditionNames } from "../find/search-fields.ts";
import { changeText, copiesText, dealCount, dealsNow, dealsText, lookups, rangeText, startFrom, targetFrom, type DealsNow } from "./deals.ts";
import type { HistoryActions } from "./OpenedEntry.tsx";
import { openEntry, recheck } from "./load.ts";
import { checkedText, dayText, price, timeText, type Left } from "./words.ts";
import page from "./History.module.css";
import { useBackOnline } from "../../back-online.ts";
import styles from "./CardLine.module.css";

type Saved<K extends PastSearch["kind"]> = Extract<PastSearch, { kind: K }>;
interface Loaded { find?: Saved<"find">; value?: Saved<"value">["value"] }
/** Longer than the server gives eBay. */
const RECHECK_MS = 12_000;

/** One card's Find and Value lookups: what is still for sale, a new search, and what it's worth. `onLeft` hears what a recheck found. */
export function CardLine({ entry, actions, onLeft }: { entry: HistoryEntry; actions: HistoryActions; onLeft: (id: string, left: Left) => void }) {
    const [loaded, setLoaded] = useState<Loaded | "loading" | "error">("loading"), [attempt, setAttempt] = useState(0);
    const { find, value } = lookups(entry);
    useEffect(() => {
        const controller = new AbortController(), { signal } = controller;
        setLoaded("loading");
        const search = async (one: HistoryEntry | undefined) => { const opened = one && await openEntry(one, signal); return opened?.kind === "search" ? opened.details.search : undefined; };
        // The page still opens when only the older of the two can't be read.
        const [lead, also] = [search(entry), search(entry.also).catch(() => undefined)];
        Promise.all([lead, also]).then(both => {
            if (signal.aborted) return;
            const found = both.find(one => one?.kind === "find"), priced = both.find(one => one?.kind === "value");
            setLoaded({ ...(found?.kind === "find" && { find: found }), ...(priced?.kind === "value" && { value: priced.value }) });
        }, () => { if (!signal.aborted) setLoaded("error"); });
        return () => controller.abort();
    }, [find?.id, value?.id, find?.at, value?.at, attempt]);
    useBackOnline(loaded === "error", () => setAttempt(n => n + 1));
    if (loaded === "loading") return <Waiting>Opening…</Waiting>;
    if (loaded === "error") return <div className={page.message} role="alert"><p className={page.messageTitle}>This one didn't open</p><p>It's still saved. Check your connection and try again.</p><button type="button" onClick={() => setAttempt(n => n + 1)}>Try again</button></div>;
    return <>
        {loaded.find && find ? <Deals key={find.id} entry={find} search={loaded.find} actions={actions} onLeft={onLeft} />
            : loaded.value && <Ask title="No deals searched yet" onFind={() => actions.find(startFrom(loaded.value!))}>
                {loaded.value.target.kind === "graded" && loaded.value.target.grader === "SGC" ? "Find can't look for SGC slabs, so this looks for copies out of a slab." : `Looks on eBay for ${copiesText(startFrom(loaded.value).criteria)} of this card.`}</Ask>}
        {loaded.value && value ? <Worth at={value.at} entry={value} value={loaded.value} named={loaded.find !== undefined && copiesText(loaded.find.criteria) !== copiesText(startFrom(loaded.value).criteria)} actions={actions} />
            : loaded.find && <Section title="What it's worth" action="Check its value" onAction={() => actions.value({ value: [loaded.find!.criteria.name, loaded.find!.criteria.set, loaded.find!.criteria.number].filter(Boolean).join(" "), target: targetFrom(loaded.find!.criteria) })} />}
    </>;
}

const Waiting = ({ children }: { children: string }) => <div className={page.loading} role="status"><span className={page.hidden}>{children}</span></div>;
const Down = () => <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m6 9 6 6 6-6" /></svg>;

/** `quiet` once a deal below it has the screen's one filled button. */
function Ask({ title, children, range, quiet = false, onFind }: { title: string; children?: ReactNode; range?: string | null; quiet?: boolean; onFind: () => void }) {
    return <div className={styles.ask}>
        <div role="status"><p>{title}</p>{children && <p>{children}</p>}{range && <p>A new search keeps your price limit, {range}.</p>}</div>
        <button type="button" data-quiet={quiet || undefined} onClick={onFind}><svg viewBox="0 0 24 24" aria-hidden="true">{PAGE_ICONS.search}</svg>Find deals now</button>
    </div>;
}
function Section({ title, note, action, onAction, children }: { title: string; note?: string; action?: string; onAction?: () => void; children?: ReactNode }) {
    return <section className={styles.section}><header><h4>{title}</h4>{note && <span>{note}</span>}{action && <button type="button" onClick={onAction}>{action}</button>}</header>{children}</section>;
}

function Deals({ entry, search: { criteria, copies }, actions, onLeft }: { entry: HistoryEntry; search: Saved<"find">; actions: HistoryActions; onLeft: (id: string, left: Left) => void }) {
    const openOne: OpenOne = useRef(null), [deals, setDeals] = useState<DealsNow | null>(null), found = entry.result.kind === "find" ? entry.result.copies : 0;
    useEffect(() => {
        if (!copies.length) return;
        const controller = new AbortController();
        recheck(entry.id, AbortSignal.any([controller.signal, AbortSignal.timeout(RECHECK_MS)])).catch(() => []).then(now => {
            if (controller.signal.aborted) return;
            const deals = dealsNow(copies, now);
            setDeals(deals);
            if (deals.gone || deals.changed || deals.left.some(({ change }) => change)) onLeft(entry.id, { count: deals.left.length, best: deals.best, bestCents: deals.left.length ? Math.min(...deals.left.map(({ copy }) => copy.totalCents)) : null });
        });
        return () => controller.abort();
    }, []);
    // A page left open can outlive the six hours its listings may be shown for.
    const [shown, setShown] = useState(() => listingsShown(entry.at));
    useEffect(() => {
        const look = () => setShown(listingsShown(entry.at)), timer = setInterval(look, 60_000);
        document.addEventListener("visibilitychange", look);
        return () => { clearInterval(timer); document.removeEventListener("visibilitychange", look); };
    }, [entry.at]);
    const start = () => actions.find({ criteria }), range = rangeText(criteria), wanted = copiesText(criteria);
    if (!found) return <Ask title={checkedText(entry.at, "Last searched")} range={range} onFind={start}>Nothing for sale matched then. A new search looks for {wanted} again.</Ask>;
    if (!copies.length || !shown) return <Ask title={checkedText(entry.at, "Last searched")} range={range} onFind={start}>{found === 1 ? "That deal is" : `Those ${found} deals are`} out of date. A new search looks for {wanted} again.</Ask>;
    const at = timeText(entry.at), title = checkedText(entry.at, "Found");
    if (!deals) return <><Ask title={title} range={range} quiet onFind={start}>{copies.length === 1 ? "Checking that it's still for sale…" : "Checking which are still for sale…"}</Ask><Waiting>Checking eBay…</Waiting></>;
    const says = dealsText(deals, title, at), rows = deals.best ? deals.left.slice(1) : deals.left;
    return <>
        <Ask title={says.title} range={range} quiet={deals.best} onFind={start}>{says.text}</Ask>
        {deals.left.length > 0 && <Section title={dealCount(deals.left.length)} note={deals.read ? "checked just now" : `from ${at}`}>
            {deals.best && <Best {...deals.left[0]!} openOne={openOne} />}
            {rows.length > 0 && <ul className={styles.rows}>{rows.map(({ copy, change }) => <li key={copy.itemId}><Opens openOne={openOne}>
                <summary><CopyPhoto url={copy.imageUrl} /><span><b>{nameOf(copy)}</b>{PHOTO_GRADES_SHOWN && !copy.slab && copy.psa !== null && <small>PSA {copy.psa}, our photo grade</small>}{change !== 0 && <small data-moved>{changeText(change)}</small>}</span><span className={styles.cost}><strong>{price(copy.totalCents)}</strong><Down /></span></summary>
                {open => <div>{open && <Evidence copy={copy} />}<p>{copy.title}</p><p>With shipping, before tax.</p><EbayLink quiet url={copy.url} label={`View on eBay: ${nameOf(copy)}, ${price(copy.totalCents)}`} /></div>}</Opens></li>)}</ul>}
        </Section>}
    </>;
}
/** Closes the deal that is open now, if one is. */
type OpenOne = RefObject<(() => void) | null>;
/** Its photos are asked for only once it's opened. Opening one closes the one before it, and it stays where it was on screen. */
function Opens({ openOne, children, ...more }: { openOne: OpenOne; children: [ReactNode, (open: boolean) => ReactNode]; className?: string }) {
    const [open, setOpen] = useState(false), close = useRef(() => setOpen(false)).current;
    function turn(next: boolean) {
        if (next && openOne.current !== close) { openOne.current?.(); openOne.current = close; }
        else if (!next && openOne.current === close) openOne.current = null;
        setOpen(next);
    }
    return <details {...more} open={open} onToggle={event => { if (event.target === event.currentTarget && event.currentTarget.open !== open) turn(event.currentTarget.open); }}
        onClick={event => {
            const element = event.currentTarget;
            if ((event.target as Element).closest("summary")?.parentElement !== element) return;
            event.preventDefault();
            const before = element.getBoundingClientRect().top;
            flushSync(() => turn(!open));
            // The page scrolls on a phone, the panel beside the list where there is room for one.
            for (let box: Element | null = element; box; box = box.parentElement) if (box === document.scrollingElement || box.scrollHeight > box.clientHeight && /auto|scroll/.test(getComputedStyle(box).overflowY))
                box.scrollTop += element.getBoundingClientRect().top - before;
        }}>{children[0]}{children[1](open)}</details>;
}
type Copy = DealsNow["left"][number]["copy"];
const nameOf = ({ slab, condition, title }: Copy) => slab ?? (condition && (conditionNames as Record<string, string>)[condition]) ?? title;
/** The seller's photo, or a blank card when there is none or it doesn't load. */
function CopyPhoto({ url }: { url: string | null }) {
    const [failed, setFailed] = useState(false);
    return url && !failed ? <img className={styles.copy} src={url} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" onError={() => setFailed(true)} /> : <EmptyPhoto className={styles.copy} />;
}

const hasEvidence = ({ photos, notes }: Copy) => Boolean(photos?.length || notes);
/** The seller's photos and what our check found in them, as the search showed them. */
function Evidence({ copy: { title, condition, photos = [], notes } }: { copy: Copy }) {
    const [view, setView] = useState("all"), [asked, setAsked] = useState<{ url: string; requestId: number } | null>(null);
    const urls = photos.map(({ url }) => url), area = notes?.areas.find(row => row.area === view && row.photos.length);
    const gallery = useRef<HTMLDivElement>(null);
    return <div className={styles.seen}>
        {urls.length > 0 && <div ref={gallery} className={styles.photos}><SellerPhotoGallery images={urls} title={title} openPhoto={asked} activeView={view} onView={setView}
            captions={Object.fromEntries(photos.flatMap(({ url, caption }) => caption ? [[normalizedPhoto(url), caption]] : []))}
            views={[{ key: "all", label: "All", urls }, ...area ? [{ key: area.area, label: area.area[0]!.toUpperCase() + area.area.slice(1), urls: area.photos.map(place => urls[place]!) }] : []]} /></div>}
        {notes && <div>
            {notes.warning && <p className={styles.warning}><StatusIcon tone="warning" />{notes.warning}</p>}
            {notes.summary && <ConditionReport condition={condition} summary={notes.summary} areas={notes.areas} shown={view} onShow={({ area, photos: [first] }) => {
                if (first === undefined) return;
                setView(area); setAsked(last => ({ url: urls[first]!, requestId: (last?.requestId ?? 0) + 1 }));
                gallery.current?.scrollIntoView({ block: "nearest", behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
            }} />}
        </div>}
    </div>;
}

function Best({ copy, change, openOne }: DealsNow["left"][number] & { openOne: OpenOne }) {
    return <div className={styles.best}>
        <span className={styles.badge}><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 8l4.500 4L12 5l4.500 7L21 8l-2 11H5L3 8Z" /></svg>Best pick</span>
        <CopyPhoto url={copy.imageUrl} />
        <div><b>{nameOf(copy)}</b>{PHOTO_GRADES_SHOWN && !copy.slab && copy.psa !== null && <span className={styles.grades} aria-label="Our photo grade"><i>PSA {copy.psa}</i>{copy.cgc !== null && <i>CGC {copy.cgc}</i>}</span>}
            <strong>{price(copy.totalCents)}</strong><small>with shipping, before tax</small>{change !== 0 && <small data-moved>{changeText(change)}</small>}</div>
        <a href={copy.url} target="_blank" rel="noopener noreferrer" aria-label={`View on eBay: best pick, ${price(copy.totalCents)}`}>View on eBay</a>
        {hasEvidence(copy) && <Opens openOne={openOne} className={styles.evidence}><summary><span>Photos and condition</span><Down /></summary>{open => open && <Evidence copy={copy} />}</Opens>}
    </div>;
}

const dollars = (amount: number) => price(Math.round(amount * 100));
/** `named` says which condition the price is for, when the deals above it are for others. */
function Worth({ at, entry, named, value: { printing, target, estimate, tcgplayer, conditions, pokescout }, actions }: { at: string; entry: HistoryEntry; named: boolean; value: Saved<"value">["value"]; actions: HistoryActions }) {
    const market = entry.result.kind === "value" ? entry.result.tcgplayerCents : null, day = dayText(at), when = `checked ${/^(Today|Yesterday)$/.test(day) ? day.toLowerCase() : day}`;
    const facts = ([["Pokescout price", pokescout && dollars(pokescout.price)], ["eBay sales", estimate.price !== null && dollars(estimate.price)], ["TCGplayer", market !== null && price(market)]] as const)
        .filter((fact): fact is readonly ["Pokescout price" | "eBay sales" | "TCGplayer", string] => Boolean(fact[1]));
    const rows = conditions.flatMap(({ condition, price: sold }) => {
        const listed = tcgplayer.find(row => row.condition === condition)?.price ?? null;
        return condition === "any" || sold === null && listed === null ? [] : [{ condition, sold, listed }];
    });
    return <Section title={named ? `What it's worth, ${targetLabel(target)}` : "What it's worth"} action="Check today's price" onAction={() => actions.value({ value: [printing.name, printing.set, printing.number].filter(Boolean).join(" "), target, printing: { ...printing, firstEdition: printing.edition === "first-edition" } })}>
        {facts.length > 0 ? <dl className={styles.facts}>{facts.map(([label, amount]) => <div key={label}><dt>{label}</dt><dd>{amount}</dd></div>)}</dl> : <p className={styles.none}>No price was found.</p>}
        {rows.length > 0 ? <details className={styles.fold}><summary><span>Every condition · {when}</span><Down /></summary>
            <div className={page.tableRoom}><table className={page.table}><thead><tr><th scope="col">Condition</th><th scope="col">eBay sales</th><th scope="col">TCGplayer</th></tr></thead>
                <tbody>{rows.map(row => <tr key={row.condition}><th scope="row">{CONDITION_NAMES[row.condition]}</th><td>{row.sold === null ? "–" : dollars(row.sold)}</td><td>{row.listed === null ? "–" : dollars(row.listed)}</td></tr>)}</tbody></table></div></details>
            : <p className={styles.none}>{when[0]!.toUpperCase() + when.slice(1)}.</p>}
    </Section>;
}
