import { useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import type { CardPrinting } from "../../../shared/card-sets.ts";
import { isExpansionName, setKey } from "../../../shared/sets.ts";
import { coverImages, erasOf, inEra, looksLikeNumber, matchingPicks, setCount, shownPicks, type SetPick } from "../set-picks.ts";
import { CardBack } from "./CardBack.tsx";
import { StockPhoto } from "./StockPhoto.tsx";
import styles from "./SetPicks.module.css";

export interface ChosenSet { set: string; number?: string; pick?: SetPick }
const FEW = 11;

const FaceDown = () => <CardBack className={`${styles.picture} ${styles.back}`} />;
/** The card's own picture, or a card face down when there is none. */
const Picture = ({ card }: { card: CardPrinting }) => card.image
    ? <StockPhoto printing={{ catalogId: card.id, name: card.name, set: card.set, number: card.number || null, edition: null, finish: null }} where="search-choices" sources={[card.image]}
        className={styles.picture} alt="" loading="lazy" decoding="async" referrerPolicy="no-referrer" fallback={<FaceDown />} />
    : <FaceDown />;
const shownCard = (pick: SetPick) => pick.cards.find(card => card.image) ?? pick.cards[0]!;

/** The set, picked by the picture of your own card in it. "Any set" is a choice like the others and starts chosen, so
 * nothing here waits to be filled in. */
export function SetPicks({ picks, loading, chosen, onPick }: { picks: SetPick[]; loading: boolean; chosen: string; onPick: (choice: ChosenSet) => void }) {
    const tiles = shownPicks(picks), eras = tiles.length > FEW ? erasOf(tiles) : [];
    const [text, setText] = useState(""), [picked, setPicked] = useState("");
    const isChosen = (pick: SetPick) => Boolean(chosen) && setKey(pick.set) === setKey(chosen);
    const era = eras.find(item => item.label === picked) ?? eras.find(item => tiles.some(pick => isChosen(pick) && inEra(pick, item))) ?? eras.at(-1);
    const typed = text.trim(), rows = typed ? matchingPicks(picks, typed) : [], shown = era ? tiles.filter(pick => inEra(pick, era)) : tiles;
    // The years in view can start past the edge of a phone.
    const years = useRef<HTMLDivElement>(null);
    useLayoutEffect(() => {
        const row = years.current, on = row?.querySelector<HTMLElement>('[aria-pressed="true"]');
        if (row && on) row.scrollLeft = on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2;
    }, [era?.label, Boolean(typed)]);
    const pickRow = ({ pick, card }: (typeof rows)[number]) => onPick({ set: pick.set, pick, ...(card && { number: card.number }) });
    // A set or number we have no picture for can still be searched.
    const asTyped = () => onPick(looksLikeNumber(typed) && !isExpansionName(typed) ? { set: "", number: typed.replace(/\s+/g, "") } : { set: typed });
    const onKeyDown = (event: KeyboardEvent) => {
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        if (typed) rows[0] ? pickRow(rows[0]) : asTyped();
    };
    return <>
        <div className={styles.find}><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></svg>
            <input name="card-set" value={text} maxLength={80} onChange={event => setText(event.target.value)} onKeyDown={onKeyDown} placeholder="Set or number" aria-label="Set or number" autoComplete="off" autoCapitalize="off" spellCheck={false} enterKeyHint="done"
                // Leaves room for the matches above a phone's keyboard.
                onFocus={event => { if (window.matchMedia("(pointer: coarse)").matches) event.currentTarget.parentElement?.scrollIntoView({ block: "start", behavior: "instant" }); }} />
            {text && <button type="button" aria-label="Clear" onClick={() => setText("")}>×</button>}</div>
        {typed ? <ul className={styles.rows} data-short={rows.length < 5 || undefined}>
            {rows.map(row => { const { set, year, name, exact, key } = row.pick, at = set.toLowerCase().indexOf(typed.toLowerCase()); return <li key={key}><button type="button" onClick={() => pickRow(row)}>
                <Picture card={row.card ?? shownCard(row.pick)} /><span><b>{at < 0 ? set : <>{set.slice(0, at)}<mark>{set.slice(at, at + typed.length)}</mark>{set.slice(at + typed.length)}</>}</b>
                    <small>{[!exact && name, row.card?.number, year].filter(Boolean).join(" · ")}</small></span></button></li>; })}
            {!rows.length && !loading && <li><button type="button" onClick={asTyped}><span><b>Use “{typed}”</b></span></button></li>}
        </ul> : <>
            {eras.length > 1 && <div ref={years} className={styles.eras} role="group" aria-label="When it came out">{eras.map(item => <button key={item.label} type="button" aria-pressed={item === era} onClick={() => setPicked(item.label)}>{item.label}</button>)}</div>}
            {(picks.length > 0 || loading) && <div className={styles.picks} aria-busy={loading} style={{ "--n": Math.max(4, Math.min(8, shown.length + 1)) } as CSSProperties}>
                <button type="button" className={styles.pick} data-any="" aria-pressed={!chosen} onClick={() => onPick({ set: "" })}>
                    <span className={styles.fan}>{coverImages(picks, "", "").map(url => <img key={url} src={url} alt="" decoding="async" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; }} />)}</span>
                    <b>Any set</b>{picks.length > 0 && <small>All {setCount(picks)}</small>}</button>
                {shown.map(pick => <button key={pick.key} type="button" className={styles.pick} aria-pressed={isChosen(pick)} onClick={() => onPick({ set: pick.set, pick })}>
                    <Picture card={shownCard(pick)} /><b>{pick.set}</b>{!pick.exact && <small>{pick.name}</small>}<small>{pick.year}</small></button>)}
                {!picks.length && loading && Array.from({ length: 5 }, (_, index) => <span key={index} className={styles.pick} aria-hidden="true"><span className={styles.picture} data-loading="" /></span>)}
            </div>}
        </>}
    </>;
}
