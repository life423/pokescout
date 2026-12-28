import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { AdminPanel } from "./components/account/AdminPanel";
import { SnipesPage } from "./sniper/SnipesPage";
import { SNIPER_SHOWN } from "./sniper/shown.ts";
import { Drawer } from "./components/common/Drawer";
import { ShippingDestination } from "./components/account/ShippingDestination";
import { CardSearch, type SearchGate, type SearchStart } from "./components/find/CardSearch";
import { SignIn } from "./components/account/SignIn";
import { AccountPage } from "./components/account/AccountPage";
import { AccountMenu, type MenuItem } from "./components/account/AccountMenu";
import { HistoryPage } from "./components/history/HistoryPage.tsx";
import { RecentPreview } from "./components/history/RecentPreview.tsx";
import { HISTORY_NAME } from "./components/history/words.ts";
import { PAGE_ICONS } from "./page-icons.tsx";
import { HeaderLinks } from "./components/common/HeaderLinks";
import { PutAwayLeftover } from "./components/put-away/usePutAway.tsx";
import { PhoneDock } from "./components/common/PhoneDock.tsx";
import { ReplayBanner } from "./components/find/ReplayBanner";
import { PhotoGrader } from "./components/grade/PhotoGrader";
import { ValueLookup } from "./components/value/ValueLookup";
import { MoversPage } from "./components/movers/MoversPage.tsx";
import { MoversPreview } from "./components/movers/MoversPreview.tsx";
// Every page ships in the one script: a page fetched on demand is gone once an update replaces the files an open tab knows.
import { FlipPage } from "./components/flips/FlipPage.tsx";
import { FLIP_SHOWN } from "./components/flips/shown.ts";
import { PageBoundary } from "./components/common/PageBoundary";
import { findQuery, valueQuery } from "./components/movers/format.ts";
import type { HistoryEntry } from "../../shared/history.ts";
import type { MoverRow } from "../../shared/movers/types.ts";
import { TrainingReview } from "./components/grade/TrainingReview";
import { entryState, pushEntry, type EntryState } from "./back.ts";
import { RunningSearch } from "./components/find/RunningSearch.tsx";
import { askedSearch, stopSearch } from "./components/find/stop-search.ts";
import { watchKeyboard } from "./keyboard.ts";
import { usePhone, useRecentInBar, useWide } from "./phone.ts";
import { fetchAccount, signOut, type AccountState } from "./api";
import { carriedSearch, useHold, watchForUpdates } from "./update.ts";
import styles from "./App.module.css";

// The search a signed-out visitor typed survives the trip to Google and back.
const PENDING_SEARCH = "pokescout:search-after-sign-in";
const PAGES = [
    { view: "search", label: "Find a card", short: "Find", icon: PAGE_ICONS.search },
    { view: "value", label: "Check value", short: "Value", icon: PAGE_ICONS.value },
    { view: "flip", label: "Flip a card", short: "Flip", icon: PAGE_ICONS.flip },
    { view: "movers", label: "Movers", short: "Movers", icon: PAGE_ICONS.movers },
    { view: "grade", label: "Grade a card", short: "Grade", icon: PAGE_ICONS.grade },
    // Hidden for now (sniper/shown.ts). When shown, it is on the bar where there is room and in the menu elsewhere.
    { view: "auctions", label: "Sniper", short: "Sniper", icon: PAGE_ICONS.auctions },
] as const;
const VIEWS = ["search", "value", "flip", "movers", "grade", "auctions", "history", "account", "admin", "training"] as const;
type View = typeof VIEWS[number];
/** What Check value looks up on opening: the search text, and the exact printing when Movers sent it. */
type ValueStart = Pick<EntryState, "value" | "card" | "printing" | "target" | "salesLater">;
const savedValue = (): ValueStart => { const { value, card, printing, target, salesLater } = entryState(); return { value, card, printing, target, salesLater }; };
const savedView = () => VIEWS.find(view => view === entryState().view);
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
    // A card Movers opened in Check value; any nav click clears it, and one on Check value itself starts that page over.
    const [valueSearch, setValueSearch] = useState<ValueStart>(savedValue);
    const [valueStart, setValueStart] = useState(0);
    // Flip's own nav button starts that page over too, when a search or card is open on it.
    const [flipStart, setFlipStart] = useState(0);
    // Recent cards does too, when one of them is open over its list.
    const [historyStart, setHistoryStart] = useState(0);
    // A search another page or a sign-in asked Find for. Each one remounts the search and is taken as it is sent, so nothing that
    // remounts it later, such as signing out and in, can pay for it again. The id stays, to keep the page that is showing it.
    const [findSearch, setFindSearch] = useState<{ query?: string; again?: SearchStart; id: number }>({ again: carriedSearch, id: 0 });
    const askFind = (search: { query?: string; again?: SearchStart }) => setFindSearch(({ id }) => ({ ...search, id: id + 1 }));
    const findTaken = (taken: number) => setFindSearch(search => search.id === taken ? { id: taken } : search);
    const [view, setView] = useState<View>(() => {
        const requested = new URLSearchParams(window.location.search).get("view");
        return ebayReturnNotice || requested === "sniper" ? "auctions" : requested === "grade" ? "grade" : requested === "value" ? "value" : requested === "flip" ? "flip" : requested === "movers" ? "movers" : requested === "history" ? "history" : requested === "training" ? "training" : savedView() ?? "search";
    });
    // Find and Grade keep what they show while another page is open, so their tabs also return to how far down each was. A tap on the open page's own tab goes to its top.
    const places = useRef<Partial<Record<View, number>>>({}), shownView = useRef(view), returning = useRef(false);
    useLayoutEffect(() => {
        const moved = shownView.current !== view;
        shownView.current = view;
        if (moved && returning.current) window.scrollTo({ top: places.current[view] ?? 0, behavior: "instant" });
        returning.current = false;
    }, [view]);
    /** A search another page asked for while Find is still working on one. Starting it ends that one, so the person chooses. */
    const [waitingFind, setWaitingFind] = useState<{ search: { query?: string; again?: SearchStart }; card: string; running: string } | null>(null);
    function askToFind(card: string, search: { query?: string; again?: SearchStart }) {
        const running = askedSearch();
        if (running) setWaitingFind({ search, card, running: running.card || "another card" });
        else findFrom(search);
    }
    /** Starts a search on Find from another page. It opens at the top, not where the last search was left. */
    function findFrom(search: { query?: string; again?: SearchStart }) {
        delete places.current.search;
        askFind(search);
        openPage("search");
    }
    /** Opens a page as a step Back can undo. `value` and the rest are what Check value should look up; `flip` is a search for Flip to run. */
    function openPage(next: View, { value, card, printing, target, salesLater }: ValueStart = {}, flip?: string) {
        // The start screen is already one step behind a card typed there.
        if (next === "value" && next === view && !value && entryState().lookedUp) { window.history.back(); return; }
        const url = new URL(window.location.href), leavesFlip = next === "flip" && next === view && url.searchParams.has("q"), leavesRecent = next === "history" && next === view && Boolean(entryState().past?.stepped);
        for (const name of ["view", "q", "card"]) url.searchParams.delete(name);
        if (flip) { url.searchParams.set("view", "flip"); url.searchParams.set("q", flip); }
        // A card opened from Check value's own start screen is a step too, so Back returns to that screen.
        if (next !== view || leavesFlip || leavesRecent || value && value !== valueSearch.value) pushEntry(url, { view: next, value, card, printing, target, salesLater, movers: undefined, past: undefined, gradeView: undefined, gradeArchive: undefined, lookedUp: undefined });
        else if (value !== valueSearch.value) window.history.replaceState({ ...entryState(), value, card, printing, target, salesLater }, "", url);
        if (next === "value" && next === view && !value) setValueStart(count => count + 1);
        if (leavesFlip) setFlipStart(count => count + 1);
        if (leavesRecent) setHistoryStart(count => count + 1);
        if (next !== view) { places.current[view] = window.scrollY; returning.current = next === "search" || next === "grade"; }
        setValueSearch({ value, card, printing, target, salesLater }); setView(next);
        window.scrollTo({ top: 0 });
    }
    /** Opens one past search or grade from Find's start screen, one step from it, so Back returns there. */
    function openRecent(entry: HistoryEntry) {
        pushEntry(window.location.pathname, { view: "history", past: { open: entry, stepped: true, from: "find" }, value: undefined, card: undefined, printing: undefined, target: undefined, salesLater: undefined, movers: undefined, gradeView: undefined, gradeArchive: undefined, lookedUp: undefined });
        places.current[view] = window.scrollY;
        setView("history");
        window.scrollTo({ top: 0 });
    }
    useEffect(() => {
        if (!savedView()) window.history.replaceState({ ...entryState(), view }, "");
        const back = () => { places.current = {}; setValueSearch(savedValue()); setView(savedView() ?? "search"); };
        window.addEventListener("popstate", back);
        return () => window.removeEventListener("popstate", back);
        // The first page is written down once; openPage writes every later one.
    }, []);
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
    // An older page may only open itself again from Find, where the search says when it is empty.
    useHold("app", view !== "search" || settingsOpen);
    useEffect(() => watchForUpdates(() => { fetchAccount().catch(() => {}); }), []);
    const signedOut = account?.signInRequired === true && account.account === null;
    // A page this visitor can't open (a ?view= link while signed out, Admin for others) shows Find a card instead of a blank page.
    // Hidden for now (flips/shown.ts). When shown, real flip searches are switched on per account by the server; development shows the page on sample prices without it.
    const canFlip = FLIP_SHOWN && (import.meta.env.DEV || Boolean(account?.flips));
    const wide = useWide(), phone = usePhone(), recentInBar = useRecentInBar();
    const pages = PAGES.filter(item => item.view === "flip" ? canFlip : item.view === "auctions" ? SNIPER_SHOWN && wide : true);
    // A phone's bar has three pages and Menu. Flip is in the menu; Movers is too, and opens from Check value's start screen, so that tab stays lit on it.
    const tabs = phone ? pages.filter(item => item.view !== "movers" && item.view !== "flip") : pages;
    const barred = (view === "admin" || view === "training") && !account?.isAdmin || view === "flip" && !canFlip || view === "auctions" && !SNIPER_SHOWN;
    const page = signedOut || barred ? "search" : view;
    const tab = phone && page === "movers" ? "value" : page;
    const showValue = (row: MoverRow) => openPage("value", { value: valueQuery(row), target: { kind: "raw", condition: row.allConditions ? "any" : row.condition ?? "NM" }, card: { tcgplayerId: row.tcgplayerId, printing: row.printing } });
    // The tab, history and bookmarks name the page they're on.
    const title = signedOut ? "Sign in" : page === "history" ? HISTORY_NAME : page === "account" ? "Account" : page === "admin" ? "Admin" : page === "training" ? "Training photos" : PAGES.find(item => item.view === page)!.label;
    useEffect(() => { document.title = `Pokescout · ${title}`; }, [title]);
    // Once opened, the grader stays, so switching pages never loses the photos taken for a grade.
    const [graderOpened, setGraderOpened] = useState(false);
    useEffect(() => { if (signedOut) setGraderOpened(false); else if (page === "grade") setGraderOpened(true); }, [page, signedOut]);
    // A phone's tabs step aside while its keyboard is up (App.module.css).
    useEffect(watchKeyboard, []);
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
        // The nav only exists once the account has loaded.
    }, [tab, account === null, wide, phone]);
    useEffect(() => {
        const query = account?.account && takePendingSearch();
        if (query && !findSearch.query && !findSearch.again) askFind({ query });
    }, [account?.account]);

    useEffect(() => { if (barred && account && !signedOut) setView("search"); }, [barred, account, signedOut]);

    // Leaving Flips drops its search from the address bar, so a refresh stays on the page you moved to.
    useEffect(() => {
        const url = new URL(window.location.href);
        if (view === "flip" || url.searchParams.get("view") !== "flip") return;
        for (const name of ["view", "q", "card"]) url.searchParams.delete(name);
        window.history.replaceState(window.history.state, "", url);
    }, [view]);

    const gate: SearchGate | undefined = account?.signInRequired ? {
        signedOut,
        onSignInNeeded: query => { try { if (query) sessionStorage.setItem(PENDING_SEARCH, query); } catch { /* the search just won't resume */ } void refreshAccount(); },
        onSearchSent: () => { void refreshAccount(); },
        admin: Boolean(account.isAdmin),
        // Signed in, the balance lives in the menu, so the search row stays for the search.
        hint: signedOut ? "One free search every day" : null,
    } : undefined;

    const balance = account ? balanceText(account.searches) : null;
    const leave = () => { void signOut().then(setAccount); };
    const history: MenuItem = { label: HISTORY_NAME, current: page === "history", onSelect: () => openPage("history") };
    const sniper: MenuItem[] = SNIPER_SHOWN ? [{ label: "Sniper", current: page === "auctions", onSelect: () => openPage("auctions") }] : [];
    const admin: MenuItem[] = account?.isAdmin ? [{ label: "Admin", current: page === "admin", onSelect: () => openPage("admin") }] : [];
    // A phone's Account page holds what Settings does.
    const tools: MenuItem[] = [...admin, { label: "Settings", onSelect: () => setSettingsOpen(true) }];

    return <div className={styles.shell} data-page={page}>
        {account && !signedOut && <ReplayBanner />}
        {account && !signedOut && <PutAwayLeftover onUndone={() => setHistoryStart(count => count + 1)} />}
        <header className={styles.header}><a className={styles.brand} href="/" aria-label="Pokescout home" onClick={event => { if (event.metaKey || event.ctrlKey || event.shiftKey) return; event.preventDefault(); openPage("search"); }}>
            <h1 className={styles.title}>Pokescout</h1>
        </a>
        {account && !signedOut && <>
            {/* The everyday pages: a top nav, or on phones a dock at the bottom that holds the menu too. */}
            {phone ? <PhoneDock tabs={tabs} tab={tab} onTab={openPage} onSignOut={account.account ? leave : null}
                items={[...canFlip ? [{ label: "Flip", current: page === "flip", onSelect: () => openPage("flip") }] : [], history, { label: "Movers", current: page === "movers", onSelect: () => openPage("movers") }, ...sniper, { label: "Account", current: page === "account", onSelect: () => openPage("account") }, ...admin]} />
            : <nav ref={navRef} className={styles.nav} aria-label="Workspace" data-section={tabs.some(item => item.view === tab) ? tab : undefined}>
                <span className={styles.navIndicator} aria-hidden="true" />
                {tabs.map(item => <button key={item.view} type="button" className={styles.navButton} data-section={item.view} aria-current={tab === item.view ? "page" : undefined}
                    onClick={() => openPage(item.view)}>
                    <span className={styles.navPill}><svg className={styles.navIcon} viewBox="0 0 24 24" aria-hidden="true">{item.icon}</svg></span><span className={styles.navLong}>{item.label}</span><span className={styles.navShort}>{item.short}</span>
                </button>)}
            </nav>}
            {account.account && !phone && (wide ? <HeaderLinks items={[history, ...tools, { label: "Sign out", onSelect: leave }]} />
                : <div className={styles.corner}>
                    {recentInBar && <button type="button" className={styles.recent} aria-current={history.current ? "page" : undefined} onClick={history.onSelect}>{HISTORY_NAME}</button>}
                    <AccountMenu account={account.account} balanceLine={balance} onSignOut={leave}
                    items={[...recentInBar ? [] : [history], ...sniper, ...tools]} /></div>)}
        </>}</header>
        <main className={styles.main}>
            {/* Signed out, the only thing on the page is sign-in: every API call needs the owner's session. */}
            {account && signedOut && <section className={styles.signedOut} aria-labelledby="signed-out-title">
                <h2 id="signed-out-title">Sign in to Pokescout</h2>
                <SignIn available={account.available} notice={signInNotice} />
            </section>}
            {account && !signedOut && <>
                {/* Signing in remounts the search so it loads the account's settings. */}
                <div hidden={page !== "search"}><PageBoundary><CardSearch active={page === "search"} key={findSearch.id} onShippingSettings={() => setSettingsOpen(true)} gate={gate} startQuery={findSearch.query} start={findSearch.again} onStartTaken={() => findTaken(findSearch.id)}
                    recent={phone ? favorites => <RecentPreview active={page === "search"} flips={canFlip} onOpen={openRecent} onSeeAll={() => openPage("history")}>{favorites}</RecentPreview> : undefined} /></PageBoundary></div>
                {(page === "grade" || graderOpened) && <div hidden={page !== "grade"}><PageBoundary><PhotoGrader active={page === "grade"} onValue={(printing, condition) => openPage("value", {
                    value: [printing.name, printing.set, printing.number].join(" "), printing, target: { kind: "raw", condition },
                })} /></PageBoundary></div>}
                {/* Keyed by page, so leaving a broken page and coming back tries it again. */}
                <PageBoundary key={page}>
                {page === "value" && <ValueLookup key={`${valueStart} ${valueSearch.value ?? ""}`} initialQuery={valueSearch.value} initialCard={valueSearch.card} moverTarget={valueSearch.target} initialSalesLater={valueSearch.salesLater}
                    initialFound={valueSearch.printing && valueSearch.target && { printing: valueSearch.printing, target: valueSearch.target }}
                    start={<MoversPreview onOpen={showValue} onSeeAll={() => openPage("movers")} />} />}
                {page === "flip" && <FlipPage key={flipStart} />}
                {page === "movers" && <MoversPage onCheckValue={showValue} onSearch={query => openPage("value", { value: query, salesLater: true })}
                    onFindCard={row => askToFind(row.name, { query: findQuery(row) })} />}
                {page === "history" && <HistoryPage key={historyStart} flips={canFlip} actions={{
                    find: again => askToFind(again.criteria.name, { again }),
                    value: start => openPage("value", start),
                    flip: query => openPage("flip", {}, query),
                    grade: () => openPage("grade") }} />}
                {page === "account" && account.account && <AccountPage email={account.account.email} balanceLine={balance} />}
                {page === "admin" && <AdminPanel onChange={refreshAccount} />}
                {/* The owner's labeling tool, in no menu: it opens at ?view=training on the computer that holds the photos. */}
                {page === "training" && <TrainingReview />}
                {SNIPER_SHOWN && page === "auctions" && <SnipesPage allowSandbox={!!account?.isAdmin} returnNotice={ebayReturnNotice} />}
                </PageBoundary>
            </>}
            {/* /terms and /privacy are whole pages the server renders (server/legal), open without sign-in. */}
            {account && <footer className={styles.footer}>
                <span>© 2026 Andrew Clark. All rights reserved.</span>
                <nav className={styles.footerLinks} aria-label="Legal"><a href="/terms">Terms of Service</a><a href="/privacy">Privacy Policy</a></nav>
            </footer>}
        </main>
        {waitingFind && !signedOut && <RunningSearch running={waitingFind.running} card={waitingFind.card} edits={waitingFind.search.again?.hold} onClose={() => setWaitingFind(null)}
            onKeep={() => { setWaitingFind(null); openPage("search"); }}
            onReplace={() => {
                const running = askedSearch();
                if (running) void stopSearch(running);
                setWaitingFind(null); findFrom(waitingFind.search);
            }} />}
        {account && !signedOut && <Drawer open={settingsOpen} onClose={() => setSettingsOpen(false)} title={phone ? "Delivery" : "Settings"}>
            <section className={styles.drawerSection}><h3>Delivery destination</h3><ShippingDestination busy={false} onSaved={() => {}} /></section>
            {/* The Account page and the menu say this elsewhere; the wide bar has neither. */}
            {wide && account.account && <section className={styles.drawerSection}><h3>Signed in</h3><p className={styles.signedIn}>{account.account.email}{balance && <span>{balance}</span>}</p></section>}
        </Drawer>}
    </div>;
}
