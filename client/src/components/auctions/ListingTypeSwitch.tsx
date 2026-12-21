import styles from "./AuctionResults.module.css";

export type ListingType = "buy-now" | "auction";

/** Buy now or Auctions, inside Find a card. The next search uses the choice. */
export function ListingTypeSwitch({ value, onChange }: { value: ListingType; onChange(value: ListingType): void }) {
    return <div className={styles.switch} role="group" aria-label="Listing type">
        <button type="button" aria-pressed={value === "buy-now"} onClick={() => onChange("buy-now")}>Buy now</button>
        <button type="button" aria-pressed={value === "auction"} onClick={() => onChange("auction")}>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><circle cx="12" cy="13" r="8" /><path d="M12 9v4l2.5 2.5M9 2h6" /></svg>
            Auctions
        </button>
    </div>;
}
