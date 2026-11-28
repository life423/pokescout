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
            <svg className={styles.logo} width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="12.5" fill="none" stroke="#5eead4" strokeWidth="2" /><path d="M1.5 14h25" stroke="#5eead4" strokeWidth="2" /><circle cx="14" cy="14" r="4" fill="var(--bg)" stroke="#a78bfa" strokeWidth="2" /></svg>
            <h1 className={styles.title}>Pokescout</h1>
        </div><nav className={styles.nav} aria-label="Workspace"><button type="button" className={styles.navButton} aria-current={view === "search" ? "page" : undefined} onClick={() => setView("search")}>Find a card</button><button type="button" className={styles.navButton} aria-current={view === "auctions" ? "page" : undefined} onClick={() => setView("auctions")}>Auction tools</button><button type="button" className={styles.navButton} aria-haspopup="dialog" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(true)}>Settings</button></nav></header>
        <main className={styles.main}>
            <div hidden={view !== "search"}><CardSearch onShippingSettings={() => setSettingsOpen(true)} /></div>
            {view === "auctions" && <AuctionSniper returnNotice={ebayReturnNotice} />}
        </main>
        <Drawer open={settingsOpen} onClose={() => setSettingsOpen(false)} title="Settings">
            <section className={styles.drawerSection}><h3>Delivery destination</h3><ShippingDestination busy={false} onSaved={() => {}} /></section>
        </Drawer>
    </div>;
}
