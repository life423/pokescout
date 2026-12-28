import { useEffect, useRef, useState, type ReactNode } from "react";
import { ApiRequestError, findCardForValue, scanCardForValue, scanSearchText, type CardFind, type CardScanResult, type PrintingOption } from "../../api";
import { canScanCards, liveCameraAvailable, photoFromFile, type CardPhoto } from "../../photo-capture.ts";
import { targetLabel, type ValueTarget } from "../../../../shared/market-value.ts";
import { entryState, pushEntry } from "../../back.ts";
import { closeKeyboard } from "../../keyboard.ts";
import { usePhone } from "../../phone.ts";
import { SmartSearch } from "../common/SmartSearch.tsx";
import { CameraCapture } from "./CameraCapture";
import { ExpandScan, glide, ScanButton, useScanSize } from "./ScanButton";
import { CardValueLookup } from "./ScanValue";
import { NEAR_MINT, type ValueSuggestion } from "./CardValue";
import type { ListedCard } from "../../../../shared/movers/types.ts";
import styles from "./ValueLookup.module.css";
import { ValueLoading } from "./ValueLoading";

// "Check a card's value". Type the card the way you'd say it ("charizard base set holo", "moonbreon",
// "1st edition blastoise psa 9"): Find a card's own reading turns it into the printings it could be.
// On a phone or tablet the camera is the other way in: the shot takes itself and one read names the card.

export { canScanCards };

type Scan = { phase: "reading"; photo: CardPhoto } | { phase: "done"; photo: CardPhoto; result: CardScanResult } | { phase: "failed"; photo: CardPhoto | null; error: string; /** The photo itself is no good, so sending it again won't help. */ unreadable?: boolean };
type Typed = { phase: "finding"; text: string } | { phase: "done"; text: string; result: CardFind; id: number } | { phase: "failed"; text: string; error: string; card?: ListedCard };

/** initialQuery opens straight to that search, as when Movers opens a card; initialCard names the exact printing it means,
 * and initialFound is one already looked up (History), with nothing left to find.
 * `initialSalesLater`: that search came from Movers, so its eBay sales wait for a press.
 * `start` fills the page until a card is looked up. */
export function ValueLookup({ initialQuery, initialCard, moverTarget, initialFound, initialSalesLater = false, start }: { initialQuery?: string; initialCard?: ListedCard; moverTarget?: ValueTarget; initialFound?: { printing: PrintingOption; target: ValueTarget }; initialSalesLater?: boolean; start?: ReactNode } = {}) {
    const [text, setText] = useState(initialQuery ?? "");
    const [typed, setTyped] = useState<Typed | null>(() => initialFound ? { phase: "done", text: initialQuery ?? initialFound.printing.name, id: 0,
        result: { input: initialFound.printing.name, options: [initialFound.printing], target: initialFound.target, truncated: false, notes: [] } } : null);
    // Only for the card Movers sent: one typed or scanned here gets everything at once.
    const [salesLater, setSalesLater] = useState(initialSalesLater);
    const [camera, setCamera] = useState(false);
    const [scan, setScan] = useState<Scan | null>(null);
    const [scanner] = useState(canScanCards);
    const [smallScan, setSmallScan] = useScanSize();
    const ways = useRef<HTMLDivElement>(null);
    const scanRow = useRef<HTMLDivElement>(null);
    const phone = usePhone();
    const fileInput = useRef<HTMLInputElement>(null), cameraInput = useRef<HTMLInputElement>(null);
    const abort = useRef<AbortController | null>(null);
    const searches = useRef(0);
    useEffect(() => () => abort.current?.abort(), []);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- run once for the query it opened with
    useEffect(() => { if (initialQuery && !initialFound) void find(initialQuery, initialCard); }, []);

    // A card looked up from the start screen is a step over it, so Back returns there; the next cards take that step's place.
    // The step names what was typed, so coming back from another page looks it up again. A scan's photo isn't kept, so its step goes on back.
    function step(value?: string) {
        const change = { view: "value", value, card: undefined, printing: undefined, target: undefined, salesLater: undefined };
        setSalesLater(false);
        if (idle) pushEntry(window.location.href, { ...change, lookedUp: true });
        else window.history.replaceState({ ...entryState(), ...change }, "");
    }
    useEffect(() => {
        const leaveLostScan = () => {
            const { lookedUp, value } = entryState();
            if (!lookedUp || value) return false;
            window.history.replaceState({ ...entryState(), lookedUp: undefined }, "");
            window.history.back();
            return true;
        };
        leaveLostScan();
        const back = () => {
            if (leaveLostScan()) return;
            if (entryState().value) return;
            abort.current?.abort();
            setTyped(null); setScan(null); setText(""); setCamera(false);
        };
        window.addEventListener("popstate", back);
        return () => window.removeEventListener("popstate", back);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- a new query opens this page afresh
    }, []);

    function restart() {
        abort.current?.abort();
        const controller = new AbortController();
        abort.current = controller;
        return controller;
    }
    /** The first card on the page folds a big scan button; later ones change nothing about it. */
    function glideIfOpening(change: () => void) { if (scanner && idle && !smallScan) glide(change); else change(); }
    async function find(input: string, card?: ListedCard) {
        const query = input.trim();
        if (!query) return;
        const controller = restart();
        glideIfOpening(() => { setScan(null); setTyped({ phase: "finding", text: query }); });
        const id = ++searches.current, show = (result: CardFind) => {
            if (!controller.signal.aborted) setTyped({ phase: "done", text: query, result: card && moverTarget ? { ...result, target: moverTarget } : result, id });
        };
        try { show(await findCardForValue(query, controller.signal, card, show)); }
        catch (reason) { if (!controller.signal.aborted) setTyped({ phase: "failed", text: query, card, error: reason instanceof Error ? reason.message : "That card couldn't be found. Try again." }); }
    }
    function startScan() {
        // A live camera needs a secure page; otherwise the phone's own camera app takes the photo.
        if (liveCameraAvailable()) setCamera(true); else cameraInput.current?.click();
    }
    async function read(photo: CardPhoto) {
        setCamera(false);
        setText("");
        step();
        const controller = restart();
        glideIfOpening(() => { setTyped(null); setScan({ phase: "reading", photo }); });
        let prefilled = false;
        const show = (result: CardScanResult) => {
            if (controller.signal.aborted) return;
            setScan({ phase: "done", photo, result });
            if (!result.options.length && !prefilled) {
                prefilled = true;
                setText(current => current || scanSearchText(result));
            }
        };
        try { show(await scanCardForValue(photo.dataUrl, controller.signal, show)); }
        catch (reason) { if (!controller.signal.aborted) setScan({ phase: "failed", photo, error: reason instanceof Error ? reason.message : "The card couldn't be read. Try again.",
            unreadable: reason instanceof ApiRequestError && reason.code === "PHOTO_UNREADABLE" }); }
    }
    /** Sends the same photo again. Its button goes away, so the focus moves to the photo's row. */
    function reread(photo: CardPhoto) { scanRow.current?.focus({ preventScroll: true }); void read(photo); }
    async function picked(files: FileList | null) {
        const file = files?.[0];
        if (!file) return;
        try { await read(await photoFromFile(file)); }
        catch (reason) { setScan({ phase: "failed", photo: null, error: reason instanceof Error ? reason.message : "That photo couldn't be opened." }); }
    }

    const scanned = scan?.phase === "done" ? scan.result : null;
    const reading = scanned?.reading;
    const found = typed?.phase === "done" ? typed.result : null;
    const scanSuggestions: ValueSuggestion[] = scanned?.target ? [{ label: `From photo · ${targetLabel(scanned.target)}`, target: scanned.target }] : [];
    const idle = !typed && !scan && !initialQuery;
    // Once a card is on the page its price leads, so the scan button is small there whatever the person chose for the start.
    const small = smallScan || !idle;
    // The field keeps the whole row when the scan button is small, so the two buttons share its right end: Check while there are new words to look up, Scan the rest of the time.
    const typing = !!text.trim() && text.trim() !== typed?.text;
    return <section className={styles.lookup} aria-labelledby="value-title">
        <input ref={fileInput} type="file" accept="image/*" hidden onChange={event => { void picked(event.target.files); event.target.value = ""; }} />
        <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={event => { void picked(event.target.files); event.target.value = ""; }} />
        {camera && <CameraCapture side="front" auto title="Scan a card" onCapture={photo => void read(photo)} onCancel={() => setCamera(false)}
            onUpload={() => { setCamera(false); fileInput.current?.click(); }} />}

        <header className={styles.intro} data-answered={!idle || undefined}>
            <h2 id="value-title">Check a card's <span className={styles.gold}>value</span></h2>
            <p className={styles.lede}>{scanner && phone ? "Scan it or type it to see its price and how it's changed." : scanner ? "Scan or type a card to see its price and how it's changed."
                : "Type a name, set, card number or nickname to see its price and how it's changed."}</p>
        </header>
        <div ref={ways} className={styles.ways} data-scan={scanner ? small ? "small" : "big" : undefined} data-typing={typing || undefined}>
            <SmartSearch text={text} onText={setText} section="value" label="Card" conditions editions answered={!!found?.options.length && text.trim() === typed?.text} onSearch={query => { closeKeyboard(); setText(query); if (query.trim()) step(query.trim()); void find(query); }}
                placeholder={scanner && small ? "Type a card, or scan it" : scanner ? "Try moonbreon" : "Try Blastoise Base Set PSA 9"}>
                {() => <button type="submit" className={styles.submit} disabled={typed?.phase === "finding"} aria-busy={typed?.phase === "finding" || undefined}>{typed?.phase === "finding" ? "Finding…" : <>Check<span className={styles.wide}> value</span></>}</button>}
            </SmartSearch>
            {scanner && <ScanButton small={small} again={!!scan} onScan={startScan} onMinimize={() => setSmallScan(true)} />}
        </div>

        {typed?.phase === "finding" && <ValueLoading query={typed.text} />}
        {typed?.phase === "failed" && <div><p className={styles.problem} role="alert">{typed.error}</p>
            <button type="button" className={styles.again} onClick={() => void find(typed.text, typed.card)}>Try again</button></div>}
        {found && <>
            {found.notes.length > 0 && <p className={styles.read}>{found.notes.join(" ")}</p>}
            {found.options.length
                ? <CardValueLookup remember salesLater={salesLater} key={typed!.phase === "done" ? typed!.id : 0} card={{ name: found.input }} preset={found.options} target={found.target ?? NEAR_MINT} more={found.truncated} />
                : <p className={styles.hint}>No card in the price catalog matches “{typed!.text}”. Try the name with its set, like “Lugia Neo Genesis”, or the number from the bottom corner, like 4/102.</p>}
        </>}

        {scan && !scanned?.options.length && <div ref={scanRow} className={styles.scanned} aria-live="polite" tabIndex={-1}>
            {scan.photo && <img src={scan.photo.dataUrl} alt="Your photo of the card" />}
            <div>
                {scan.phase === "reading" ? <><p className={styles.reading} role="status">Reading the card…</p><p className={styles.small}>Name, number and printing from your photo</p></>
                    : scan.phase === "failed" ? <><p className={styles.problem} role="alert">{scan.error}</p>
                        <div className={styles.agains}>
                            {scan.photo && !scan.unreadable && <button type="button" className={styles.again} onClick={() => reread(scan.photo!)}>Try again</button>}
                            <button type="button" className={styles.again} onClick={startScan}>{scan.photo ? "Take a new photo" : "Scan again"}</button>
                        </div></>
                    : <><p className={styles.reading}>{reading!.name}{reading!.number ? ` · ${reading!.number}` : ""}</p>
                        <p className={styles.small}>{[reading!.set, reading!.slab && `${reading!.slab.grader} ${reading!.slab.grade ?? ""} slab`].filter(Boolean).join(" · ")}</p></>}
            </div>
        </div>}
        {scanned && (scanned.options.length
            ? <CardValueLookup remember key={scanned.id} scanId={scanned.id} scanPhoto={scan?.photo?.dataUrl} card={reading!} preset={scanned.options} otherSet={scanned.otherSet && reading!.set} suggestions={scanSuggestions} editionFromPhoto={reading!.firstEdition || reading!.shadowless !== null} />
            : <div className={styles.hint}>
                <p role="status">No exact match from the photo. {typing ? "Tap Check to see possible matches." : "Enter a card name or scan again."}</p>
                {typing && <button type="button" className={styles.again} onClick={startScan}>Scan another card</button>}
            </div>)}
        {idle && scanner && smallScan && <ExpandScan onExpand={() => { setSmallScan(false); ways.current?.querySelector<HTMLButtonElement>(":scope > div > button")?.focus({ preventScroll: true }); }} />}
        {idle && start}
    </section>;
}
