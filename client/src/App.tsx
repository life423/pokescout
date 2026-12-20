import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AdminPanel } from "./components/AdminPanel";
import { AuctionSniper } from "./components/AuctionSniper";
import { Drawer } from "./components/Drawer";
import { ShippingDestination } from "./components/ShippingDestination";
import { CardSearch, type SearchGate } from "./components/CardSearch";
import { SignIn } from "./components/SignIn";
import { AccountMenu } from "./components/AccountMenu";
import { ReplayBanner } from "./components/ReplayBanner";
import { PhotoGrader } from "./components/PhotoGrader";
import { ValueLookup } from "./components/ValueLookup";
import { MoversPage } from "./components/movers/MoversPage.tsx";
import { valueQuery } from "./components/movers/format.ts";
import { TrainingReview } from "./components/TrainingReview";
import { fetchAccount, signOut, type AccountState } from "./api";
import styles from "./App.module.css";
import { foilTilt } from "./foil.ts";

// The search a signed-out visitor typed survives the trip to Google and back.
const PENDING_SEARCH = "pokescout:search-after-sign-in";
const PAGES = [
    { view: "search", label: "Find a card", short: "Find", icon: <><circle cx="11" cy="11" r="6.5" /><path d="m16 16 4.5 4.5" /></> },
    { view: "value", label: "Check value", short: "Value", icon: <><path d="M3.5 12.5V4.5a1 1 0 0 1 1-1h8l8 8-9 9z" /><circle cx="8.5" cy="8.5" r="1.6" /></> },
    { view: "movers", label: "Movers", short: "Movers", icon: <><path d="M3 17l6-6 4 4 8-8" /><path d="M15 7h6v6" /></> },
    { view: "grade", label: "Grade a card", short: "Grade", icon: <><rect x="3" y="6.5" width="18" height="13" rx="2.5" /><path d="M8.5 6.5 10 4h4l1.5 2.5" /><circle cx="12" cy="13" r="3.5" /></> },
] as const;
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
    // Until the account is known, render only the header so nothing flashes.
    const [account, setAccount] = useState<AccountState | null>(null);
    const [resumeQuery, setResumeQuery] = useState<string | null>(null);
    // A card Movers opened in Check value; any nav click clears it.
    const [valueSearch, setValueSearch] = useState<string | undefined>();
    const [view, setView] = useState<"search" | "value" | "movers" | "grade" | "auctions" | "admin" | "training">(() => {
        const requested = new URLSearchParams(window.location.search).get("view");
        return ebayReturnNotice || requested === "sniper" ? "auctions" : requested === "grade" ? "grade" : requested === "value" ? "value" : requested === "movers" ? "movers" : requested === "training" ? "training" : "search";
    });
    const refreshAccount = useCallback((signal?: AbortSignal) => fetchAccount(signal).then(setAccount,
        () => { if (!signal?.aborted) setAccount(previous => previous ?? { signInRequired: true, available: false, account: null, searches: null }); }), []);
    useEffect(() => {
        const abort = new AbortController();
        void refreshAccount(abort.signal);
        // Midnight brings a new free search; a returning tab picks it up.
        const focus = () => { void refreshAccount(); };
        window.addEventListener("focus", focus);
        return () => { abort.abort(); window.removeEventListener("focus", focus); };
    }, [refreshAccount]);
    const signedOut = account?.signInRequired === true && account.account === null;
    // A page this visitor can't open (a ?view= link while signed out, Admin for others) shows Find a card instead of a blank page.
    const page = signedOut || ((view === "admin" || view === "training") && !account?.isAdmin) ? "search" : view;
    // The active nav item's pill slides to it and takes its section's color (App.module.css).
    const navRef = useRef<HTMLElement>(null);
    useLayoutEffect(() => {
        const nav = navRef.current;
        if (!nav) return;
        const place = () => {
            const active = nav.querySelector<HTMLElement>('[aria-current="page"]');
            nav.style.setProperty("--nav-x", `${active?.offsetLeft ?? 0}px`);
            nav.style.setProperty("--nav-w", `${active?.offsetWidth ?? 0}px`);
        };
        place();
        const resized = new ResizeObserver(place);
        resized.observe(nav);
        return () => resized.disconnect();
    }, [page]);
    useEffect(() => { if (account?.account) setResumeQuery(query => query ?? takePendingSearch()); }, [account?.account]);

    useEffect(() => { if ((view === "admin" || view === "training") && account && !account.isAdmin) setView("search"); }, [view, account]);

    const gate: SearchGate | undefined = account?.signInRequired ? {
        signedOut,
        onSignInNeeded: query => { try { if (query) sessionStorage.setItem(PENDING_SEARCH, query); } catch { /* the search just won't resume */ } void refreshAccount(); },
        onSearchSent: () => { void refreshAccount(); },
        admin: Boolean(account.isAdmin),
        resumeQuery,
        hint: signedOut ? "One free search every day" : balanceText(account.searches),
    } : undefined;

    return <div className={styles.shell} data-page={page}>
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
        {account && !signedOut && <>
            {/* The three everyday pages: a top nav on wide screens, a bottom tab bar on phones. */}
            <nav ref={navRef} className={styles.nav} aria-label="Workspace" data-section={PAGES.some(item => item.view === page) ? page : undefined}>
                <span className={styles.navIndicator} aria-hidden="true" />
                {PAGES.map(item => <button key={item.view} type="button" className={styles.navButton} aria-current={page === item.view ? "page" : undefined}
                    onClick={() => { setValueSearch(undefined); setView(item.view); window.scrollTo({ top: 0 }); }}>
                    <span className={styles.navPill}><svg className={styles.navIcon} viewBox="0 0 24 24" aria-hidden="true">{item.icon}</svg></span><span className={styles.navLong}>{item.label}</span><span className={styles.navShort}>{item.short}</span>
                </button>)}
            </nav>
            {account.account && <AccountMenu account={account.account} balanceLine={balanceText(account.searches)}
                items={[{ label: "Sniper", current: page === "auctions", onSelect: () => setView("auctions") },
                    ...account.isAdmin ? [{ label: "Training photos", current: page === "training", onSelect: () => setView("training") },
                        { label: "Admin", current: page === "admin", onSelect: () => setView("admin") }] : [],
                    { label: "Settings", onSelect: () => setSettingsOpen(true) }]}
                onSignOut={() => { void signOut().then(setAccount); }} />}
        </>}</header>
        <main className={styles.main}>
            {/* Signed out, the only thing on the page is sign-in: every API call needs the owner's session. */}
            {account && signedOut && <section className={styles.signedOut} aria-labelledby="signed-out-title">
                <h2 id="signed-out-title">Sign in to Pokescout</h2>
                <SignIn available={account.available} notice={signInNotice} />
            </section>}
            {account && !signedOut && <>
                {/* Signing in remounts the search so it loads the account's settings. */}
                <div hidden={page !== "search"}><CardSearch key={signedOut ? "signed-out" : "signed-in"} onShippingSettings={() => setSettingsOpen(true)} gate={gate} /></div>
                {page === "value" && <ValueLookup key={valueSearch ?? ""} initialQuery={valueSearch} />}
                {page === "movers" && <MoversPage onOpenCard={(_id, row) => { setValueSearch(valueQuery(row)); setView("value"); window.scrollTo({ top: 0 }); }} />}
                {page === "grade" && <PhotoGrader />}
                {page === "admin" && <AdminPanel onChange={refreshAccount} />}
                {page === "training" && <TrainingReview />}
                {page === "auctions" && <AuctionSniper allowSandbox={!!account?.isAdmin} returnNotice={ebayReturnNotice} />}
            </>}
            {/* /terms and /privacy are whole pages the server renders (server/legal), open without sign-in. */}
            {account && <footer className={styles.footer}>
                <span>© 2026 Andrew Clark. All rights reserved.</span>
                <nav className={styles.footerLinks} aria-label="Legal"><a href="/terms">Terms of Service</a><a href="/privacy">Privacy Policy</a></nav>
            </footer>}
        </main>
        {account && !signedOut && <Drawer open={settingsOpen} onClose={() => setSettingsOpen(false)} title="Settings">
            <section className={styles.drawerSection}><h3>Delivery destination</h3><ShippingDestination busy={false} onSaved={() => {}} /></section>
        </Drawer>}
    </div>;
}
