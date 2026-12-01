import { useEffect, useState } from "react";
import { AuctionSniper } from "./components/AuctionSniper";
import { Drawer } from "./components/Drawer";
import { ShippingDestination } from "./components/ShippingDestination";
import { CardSearch } from "./components/CardSearch";
import { SignIn } from "./components/SignIn";
import { fetchAccount, signOut, type AccountState } from "./api";
import styles from "./App.module.css";
export function App({ ebayReturnNotice, signInNotice }: { ebayReturnNotice?: string; signInNotice?: string }) {
    const [settingsOpen, setSettingsOpen] = useState(false);
    // Until the account is known, render only the header so a signed-out visitor never sees the app flash.
    const [account, setAccount] = useState<AccountState | null>(null);
    useEffect(() => {
        const abort = new AbortController();
        fetchAccount(abort.signal).then(setAccount, () => { if (!abort.signal.aborted) setAccount({ signInRequired: false, available: false, account: null }); });
        return () => abort.abort();
    }, []);
    const signedOut = account?.signInRequired === true && account.account === null;
    const [view, setView] = useState<"search" | "auctions">(ebayReturnNotice ? "auctions" : "search");
    return <div className={styles.shell}>
        <header className={styles.header}><div className={styles.brand}>
            <svg className={styles.logo} width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><circle cx="14" cy="14" r="12.5" fill="none" stroke="#5eead4" strokeWidth="2" /><path d="M1.5 14h25" stroke="#5eead4" strokeWidth="2" /><circle cx="14" cy="14" r="4" fill="var(--bg)" stroke="#a78bfa" strokeWidth="2" /></svg>
            <h1 className={styles.title}>Pokescout</h1>
        </div>{account && !signedOut && <nav className={styles.nav} aria-label="Workspace"><button type="button" className={styles.navButton} aria-current={view === "search" ? "page" : undefined} onClick={() => setView("search")}>Find a card</button><button type="button" className={styles.navButton} aria-current={view === "auctions" ? "page" : undefined} onClick={() => setView("auctions")}>Auction tools</button><button type="button" className={styles.navButton} aria-haspopup="dialog" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(true)}>Settings</button></nav>}</header>
        <main className={styles.main}>
            {signedOut && <SignIn available={account.available} notice={signInNotice} />}
            {account && !signedOut && <>
            <div hidden={view !== "search"}><CardSearch onShippingSettings={() => setSettingsOpen(true)} /></div>
            {view === "auctions" && <AuctionSniper returnNotice={ebayReturnNotice} />}
            </>}
        </main>
        <Drawer open={settingsOpen} onClose={() => setSettingsOpen(false)} title="Settings">
            <section className={styles.drawerSection}><h3>Delivery destination</h3><ShippingDestination busy={false} onSaved={() => {}} /></section>
            {account?.account && <section className={styles.drawerSection}><h3>Account</h3>
                <p className={styles.accountEmail}>{account.account.email}</p>
                <button type="button" className={styles.signOut} onClick={() => { void signOut().then(next => { setAccount(next); setSettingsOpen(false); }); }}>Sign out</button>
            </section>}
        </Drawer>
    </div>;
}
