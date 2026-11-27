import { useState } from "react";
import { AuctionSniper } from "./components/AuctionSniper";
import { Drawer } from "./components/Drawer";
import { ShippingDestination } from "./components/ShippingDestination";
import { CardSearch } from "./components/CardSearch";
import styles from "./App.module.css";
export function App({ ebayReturnNotice }: { ebayReturnNotice?: string }) {
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [view, setView] = useState<"search" | "auctions">(ebayReturnNotice ? "auctions" : "search");
    return <div className={styles.shell}>
        <header className={styles.header}><div className={styles.brand}>
            <img className={styles.logo} src="/pokeball.png" alt="" width={44} height={44} />
            <div><h1 className={styles.title}>Pokémon Flipper</h1><p className={styles.tagline}>A better way to find your next card</p></div>
        </div><nav className={styles.nav} aria-label="Workspace"><button type="button" className={styles.navButton} aria-current={view === "search" ? "page" : undefined} onClick={() => setView("search")}>Find a card</button><button type="button" className={styles.navButton} aria-current={view === "auctions" ? "page" : undefined} onClick={() => setView("auctions")}>Auction tools</button><button type="button" className={styles.menuButton} aria-haspopup="dialog" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(true)}>Settings</button></nav></header>
        <main className={styles.main}>
            <div hidden={view !== "search"}><CardSearch onShippingSettings={() => setSettingsOpen(true)} /></div>
            {view === "auctions" && <AuctionSniper returnNotice={ebayReturnNotice} />}
        </main>
        <Drawer open={settingsOpen} onClose={() => setSettingsOpen(false)} title="Settings">
            <section className={styles.drawerSection}><h3>Delivery destination</h3><ShippingDestination busy={false} onSaved={() => {}} /></section>
        </Drawer>
    </div>;
}
