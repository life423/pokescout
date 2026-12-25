import { useState, type CSSProperties } from "react";
import type { CardPrinting } from "../../../../shared/card-sets.ts";
import { plainText } from "../../../../shared/text.ts";
import type { Suggestion } from "../../../../shared/suggestions.ts";
import { Picture } from "../find/SetPicks.tsx";
import choiceStyles from "../find/SearchChoices.module.css";
import styles from "../find/SetPicks.module.css";

/** The cards of one set, picked by picture. `anyCard` is the whole-set choice, where a whole set can be searched. */
export function CardPicks({ cards, loading, anyCard, onPick }: { cards: CardPrinting[]; loading: boolean; anyCard?: string; onPick: (card: CardPrinting | null) => void }) {
    const [text, setText] = useState(""), typed = plainText(text);
    const shown = typed ? cards.filter(card => plainText(card.name).split(" ").some(word => word.startsWith(typed)) || card.number.toLowerCase().startsWith(text.trim().toLowerCase())) : cards;
    return <>
        <div className={styles.find}><svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4.5 4.5" /></svg>
            <input value={text} maxLength={80} onChange={event => setText(event.target.value)} onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); if (typed && shown[0]) onPick(shown[0]); } }}
                placeholder="Card or number" aria-label="Card or number" autoComplete="off" spellCheck={false} enterKeyHint="done" />
            {text && <button type="button" aria-label="Clear" onClick={() => setText("")}>×</button>}</div>
        <div className={styles.picks} data-scroll="" aria-busy={loading} style={{ "--n": 8 } as CSSProperties}>
            {anyCard && !typed && <button type="button" className={styles.pick} data-any="" aria-pressed="true" onClick={() => onPick(null)}>
                <span className={styles.fan}>{cards.filter(card => card.image).slice(0, 3).map(card => <img key={card.id} src={card.image} alt="" decoding="async" referrerPolicy="no-referrer" />)}</span><b>Any card</b><small>{anyCard}</small></button>}
            {shown.map(card => <button key={card.id} type="button" className={styles.pick} aria-pressed={false} onClick={() => onPick(card)}><Picture card={card} /><b>{card.name}</b><small>{card.number}</small></button>)}
            {!cards.length && loading && Array.from({ length: 7 }, (_, index) => <span key={index} className={styles.pick} aria-hidden="true"><span className={styles.picture} data-loading="" /></span>)}
        </div>
    </>;
}

/** The suggestions as a panel of their own under a search box. */
export function SuggestionPanel(props: Parameters<typeof Suggestions>[0]) {
    return <div className={`${choiceStyles.panel} ${styles.suggesting}`}><Suggestions {...props} /></div>;
}

/** Sets and cards that finish what is being typed, each with its pictures. */
export function Suggestions({ id, items, typed, active, onPick }: { id: string; items: Suggestion[]; typed: string; active: number; onPick: (item: Suggestion) => void }) {
    return <ul id={id} role="listbox" aria-label="Suggestions" className={styles.suggest}>{items.map((item, index) => {
        const at = item.name.toLowerCase().indexOf(typed.toLowerCase()), end = at + typed.length;
        return <li key={item.kind + item.value} id={`${id}-${index}`} role="option" aria-selected={index === active} onMouseDown={event => { event.preventDefault(); onPick(item); }}>
            <span className={styles.stack} data-kind={item.kind} aria-hidden="true">{item.images.slice(0, item.kind === "set" ? 3 : 1).map(url => <img key={url} src={url} alt="" decoding="async" referrerPolicy="no-referrer" onError={event => { event.currentTarget.hidden = true; }} />)}</span>
            <span><b>{at < 0 ? item.name : <>{item.name.slice(0, at)}<mark>{item.name.slice(at, end)}</mark>{item.name.slice(end)}</>}</b><small>{item.detail}</small></span></li>;
    })}</ul>;
}
