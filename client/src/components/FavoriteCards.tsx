import { useEffect, useState } from "react";
import { drawFavorites, loadFavorites, type Favorite } from "../favorites.ts";
import styles from "./FavoriteCards.module.css";

export function FavoriteCards({ onChoose, onValue, valued }: { onChoose: (card: Favorite) => void; onValue?: (card: Favorite, opener: HTMLElement) => void; /** The card whose value is open. */ valued?: string }) {
    const [cards, setCards] = useState<Favorite[]>([]);
    const [draw, setDraw] = useState(0);
    const [loading, setLoading] = useState(true);
    useEffect(() => {
        const controller = new AbortController();
        void loadFavorites(controller.signal).then(pool => {
            if (controller.signal.aborted) return;
            setCards(previous => drawFavorites(previous, Math.random, pool));
            setLoading(false);
        });
        return () => controller.abort();
    }, [draw]);
    return <section className={styles.favorites} aria-labelledby="favorites-title">
        <div className={styles.heading}>
            <h3 id="favorites-title">Start with a favorite</h3>
            <button type="button" className={styles.shuffle} aria-disabled={loading}
                onClick={() => { if (!loading) { setLoading(true); setDraw(n => n + 1); } }} aria-label="Shuffle favorites">
                <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 6h2c5 0 8 12 13 12h3m-3-3 3 3-3 3M3 18h2c2 0 3-1.4 4.5-3.4M14.5 9.4C16 7.4 17 6 19 6h2m-3-3 3 3-3 3" />
                </svg>
                Shuffle
            </button>
        </div>
        <div className={styles.grid} aria-live="polite" aria-atomic="true" aria-busy={loading}>
            {!cards.length && [1, 2, 3].map(i => <div key={i} className={styles.placeholder} aria-hidden="true" />)}
            {cards.map(card => <div key={card.id} className={styles.tile}>
                <button type="button" className={styles.card} onClick={() => onChoose(card)}>
                    <img className={styles.glow} src={`/favorites/${card.id}.png`} alt="" aria-hidden="true" loading="lazy" decoding="async"
                        onError={event => { event.currentTarget.hidden = true; }} />
                    <img src={`/favorites/${card.id}.png`} width="250" height="350" alt="" loading="lazy" decoding="async"
                        onError={event => { event.currentTarget.hidden = true; }} />
                    <span>
                        <strong>{card.name}</strong>
                        <small><span>{card.set}</span> <span>{card.number.includes("/") ? card.number : "#" + card.number}</span></small>
                    </span>
                </button>
                {onValue && <button type="button" className={styles.value} aria-expanded={valued === card.id} onClick={event => onValue(card, event.currentTarget)} aria-label={`See the value of ${card.name}`}>Value</button>}
            </div>)}
        </div>
    </section>;
}
