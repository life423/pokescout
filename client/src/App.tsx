import { useCallback, useEffect, useState } from "react";
import { AdminPanel } from "./components/AdminPanel";
import { AuctionSniper } from "./components/AuctionSniper";
import { Drawer } from "./components/Drawer";
import { ShippingDestination } from "./components/ShippingDestination";
import { CardSearch, type SearchGate } from "./components/CardSearch";
import { SignIn } from "./components/SignIn";
import { AccountMenu } from "./components/AccountMenu";
import { ReplayBanner } from "./components/ReplayBanner";
import { PhotoGrader } from "./components/PhotoGrader";
import type { CheaperSearch } from "./components/CardValue";
import { ValueLookup } from "./components/ValueLookup";
import { fetchAccount, signOut, type AccountState } from "./api";
import styles from "./App.module.css";
import { foilTilt } from "./foil.ts";

// The search a signed-out visitor typed survives the trip to Google and back.
const PENDING_SEARCH = "pokescout:search-after-sign-in";
function takePendingSearch(): string | null {
    try { const value = sessionStorage.getItem(PENDING_SEARCH); sessionStorage.removeItem(PENDING_SEARCH); return value; }
    catch { return null; }
}
function balanceText(searches: AccountState["searches"]): string | null {
    if (!searches) return null;
    if (searches.unlimited) return "Unlimited searches";
    if (searches.freeToday) return "1 free search today";
    if (searches.paid > 0) return `${searches.paid} search${searches.paid === 1 ? "" : "es"} left`;
    return "Next free search at midnight";
}

export function App({ ebayReturnNotice, signInNotice }: { ebayReturnNotice?: string; signInNotice?: string }) {
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [signInOpen, setSignInOpen] = useState(Boolean(signInNotice));
    // Until the account is known, render only the header so nothing flashes.
    const [account, setAccount] = useState<AccountState | null>(null);
    const [resumeQuery, setResumeQuery] = useState<string | null>(null);
    // "Find it cheaper" on a scanned card opens a deal search for it.
    const [cheaper, setCheaper] = useState<CheaperSearch | null>(null);
    const findCheaper = useCallback((search: CheaperSearch) => { setCheaper(search); setView("search"); window.scrollTo({ top: 0 }); }, []);
    const [view, setView] = useState<"search" | "value" | "grade" | "auctions" | "admin">(() => {
        const requested = new URLSearchParams(window.location.search).get("view");
        return ebayReturnNotice || requested === "sniper" ? "auctions" : requested === "grade" ? "grade" : requested === "value" ? "value" : "search";
    });
    const refreshAccount = useCallback((signal?: AbortSignal) => fetchAccount(signal).then(setAccount,
        () => { if (!signal?.aborted) setAccount(previous => previous ?? { signInRequired: false, available: false, account: null, searches: null }); }), []);
    useEffect(() => {
        const abort = new AbortController();
        void refreshAccount(abort.signal);
        // Midnight brings a new free search; a returning tab picks it up.
        const focus = () => { void refreshAccount(); };
        window.addEventListener("focus", focus);
        return () => { abort.abort(); window.removeEventListener("focus", focus); };
    }, [refreshAccount]);
    const signedOut = account?.signInRequired === true && account.account === null;
    useEffect(() => { if (account?.account) setResumeQuery(query => query ?? takePendingSearch()); }, [account?.account]);

    useEffect(() => { if (view === "admin" && !account?.isAdmin) setView("search"); }, [view, account?.isAdmin]);

    const gate: SearchGate | undefined = account?.signInRequired ? {
        signedOut,
        onSignInNeeded: query => { try { if (query) sessionStorage.setItem(PENDING_SEARCH, query); } catch { /* the search just won't resume */ } setSignInOpen(true); },
        onSearchSent: () => { void refreshAccount(); },
        resumeQuery,
        hint: signedOut ? "One free search every day" : balanceText(account.searches),
    } : undefined;

    return <div className={styles.shell}>
        {account && !signedOut && <ReplayBanner />}
        <header className={styles.header}><a className={styles.brand} href="/" aria-label="Pokescout home" {...foilTilt}>
            <svg className={styles.logo} width="28" height="28" viewBox="0 0 28 28" aria-hidden="true">
                <defs><linearGradient id="pokescout-foil" x1="0" y1="0" x2="1" y2="1">
                    <stop offset="0" stopColor="var(--foil-cyan)" /><stop offset=".3" stopColor="var(--foil-mint)" /><stop offset=".55" stopColor="var(--foil-gold)" />
                    <stop offset=".8" stopColor="var(--foil-pink)" /><stop offset="1" stopColor="var(--foil-lavender)" />
                </linearGradient></defs>
                <circle cx="14" cy="14" r="12.5" fill="none" stroke="url(#pokescout-foil)" strokeWidth="2" /><path d="M1.5 14h25" stroke="url(#pokescout-foil)" strokeWidth="2" />
                <circle cx="14" cy="14" r="4" fill="var(--text)" stroke="var(--bg)" strokeWidth="2" />
            </svg>
            <h1 className={styles.title}>Pokescout</h1>
        </a>
        {account && <nav className={styles.nav} aria-label="Workspace">
            {signedOut ? <button type="button" className={styles.navButton} aria-haspopup="dialog" aria-expanded={signInOpen} onClick={() => setSignInOpen(true)}>Sign in</button> : <>
                <button type="button" className={styles.navButton} aria-current={view === "search" ? "page" : undefined} onClick={() => setView("search")}>Find a card</button>
                <button type="button" className={styles.navButton} aria-current={view === "value" ? "page" : undefined} onClick={() => setView("value")}>Check value</button>
                <button type="button" className={styles.navButton} aria-current={view === "grade" ? "page" : undefined} onClick={() => setView("grade")}>Grade a card</button>
                <button type="button" className={styles.navButton} aria-current={view === "auctions" ? "page" : undefined} onClick={() => setView("auctions")}>Sniper</button>
                {account.isAdmin && <button type="button" className={styles.navButton} aria-current={view === "admin" ? "page" : undefined} onClick={() => setView("admin")}>Admin</button>}
                <button type="button" className={styles.navButton} aria-haspopup="dialog" aria-expanded={settingsOpen} onClick={() => setSettingsOpen(true)}>Settings</button>
                {account.account && <AccountMenu account={account.account} balanceLine={balanceText(account.searches)}
                    onSignOut={() => { void signOut().then(setAccount); }} />}
            </>}
        </nav>}</header>
        <main className={styles.main}>
            {account && <>
                {/* Signing in remounts the search so it loads the account's settings. */}
                <div hidden={view !== "search"}><CardSearch key={signedOut ? "signed-out" : "signed-in"} onShippingSettings={() => setSettingsOpen(true)} gate={gate} cheaper={cheaper} onCheckValue={() => { setView("value"); window.scrollTo({ top: 0 }); }} /></div>
                {view === "value" && !signedOut && <ValueLookup onFindCheaper={findCheaper} />}
                {view === "grade" && !signedOut && <PhotoGrader onFindCheaper={findCheaper} />}
                {view === "admin" && account.isAdmin && <AdminPanel onChange={refreshAccount} />}
                {view === "auctions" && !signedOut && <AuctionSniper allowSandbox={!!account?.isAdmin} returnNotice={ebayReturnNotice} />}
            </>}
        </main>
        <Drawer open={settingsOpen} onClose={() => setSettingsOpen(false)} title="Settings">
            <section className={styles.drawerSection}><h3>Delivery destination</h3><ShippingDestination busy={false} onSaved={() => {}} /></section>
        </Drawer>
        <Drawer open={signInOpen && signedOut} onClose={() => setSignInOpen(false)} title="Sign in to search">
            <SignIn available={account?.available ?? false} notice={signInNotice} />
        </Drawer>
    </div>;
}
