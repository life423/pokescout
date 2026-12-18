import { useState, type FormEvent } from "react";
import { CardValueLookup } from "./ScanValue";
import type { FindCheaper } from "./CardValue";
import styles from "./ValueLookup.module.css";

// "Check a card's value": type a card, get one number and the sales behind it. No deal search.

/** "Charizard 4/102 Base Set" → name Charizard, number 4/102, set Base Set; "Umbreon #215" → number 215. */
export function parseCardQuery(input: string): { name: string; number: string | null; set: string | null } {
    const text = input.trim().replace(/\s+/g, " ");
    const fraction = text.match(/\b([a-z]*\d+[a-z]*)\s*\/\s*([a-z]*\d+[a-z]*)\b/i);
    const hash = fraction ? null : text.match(/#\s*([a-z]*\d+[a-z]*)\b/i);
    const number = fraction ? `${fraction[1]}/${fraction[2]}` : hash ? hash[1]! : null;
    const at = fraction?.index ?? hash?.index ?? -1;
    if (at < 0) return { name: text, number: null, set: null };
    const before = text.slice(0, at).trim(), after = text.slice(at + (fraction ?? hash)![0].length).trim();
    return { name: before || after, number, set: before && after ? after : null };
}

export function ValueLookup({ onFindCheaper }: { onFindCheaper?: FindCheaper }) {
    const [text, setText] = useState("");
    const [card, setCard] = useState<ReturnType<typeof parseCardQuery> | null>(null);
    function submit(event: FormEvent) {
        event.preventDefault();
        const parsed = parseCardQuery(text);
        if (parsed.name) setCard(parsed);
    }
    return <section className={styles.lookup} aria-labelledby="value-title">
        <h2 id="value-title">Check a card's value</h2>
        <p className={styles.lede}>One number from recent eBay sales, checked against TCGplayer. Add the card number for an exact match.</p>
        <form className={styles.form} onSubmit={submit} role="search">
            <label className={styles.field}>
                <span className={styles.srOnly}>Card</span>
                <input type="search" value={text} onChange={event => setText(event.target.value)} placeholder="Try Charizard 4/102" autoComplete="off" enterKeyHint="search" />
            </label>
            <button type="submit" className={styles.submit} disabled={!text.trim()}>Check value</button>
        </form>
        {card && <CardValueLookup key={JSON.stringify(card)} card={card} onFindCheaper={onFindCheaper} />}
        {!card && <p className={styles.hint}>Got the card in hand? <strong>Grade a card</strong> photographs it and shows its value with the grade.</p>}
    </section>;
}
