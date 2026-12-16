import { useState } from "react";
import { drawFavorites, type Favorite } from "../favorites.ts";
import styles from "./FavoriteCards.module.css";

export function FavoriteCards({ onChoose }: { onChoose: (card: Favorite) => void }) {
    const [cards, setCards] = useState(() => drawFavorites());
    return <section className={styles.favorites} aria-labelledby="favorites-title">
        <div className={styles.heading}>
            <h3 id="favorites-title">Start with a favorite</h3>
            <button type="button" className={styles.shuffle} onClick={() => setCards(drawFavorites(cards))} aria-label="Shuffle favorites">
                <svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M3 6h2c5 0 8 12 13 12h3m-3-3 3 3-3 3M3 18h2c2 0 3-1.4 4.5-3.4M14.5 9.4C16 7.4 17 6 19 6h2m-3-3 3 3-3 3" />
                </svg>
                Shuffle
            </button>
        </div>
        <div className={styles.grid} aria-live="polite" aria-atomic="true">
            {cards.map(card => <button type="button" key={card.id} className={styles.card} onClick={() => onChoose(card)}>
                <img src={`/favorites/${card.id}.png`} width="250" height="350" alt="" loading="lazy" decoding="async"
                    onError={event => { event.currentTarget.hidden = true; }} />
                <span>
                    <strong>{card.name}</strong>
                    <small>{card.set} <span>{card.number.includes("/") ? card.number : "#" + card.number}</span></small>
                </span>
            </button>)}
        </div>
    </section>;
}
