import { useEffect, useRef, useState, type FormEvent } from "react";
import { scanCardForValue, type CardScanResult } from "../api";
import { liveCameraAvailable, photoFromFile, type CardPhoto } from "../photo-capture.ts";
import { targetLabel } from "../../../shared/market-value.ts";
import { CameraCapture } from "./CameraCapture";
import { CardValueLookup } from "./ScanValue";
import type { FindCheaper, ValueSuggestion } from "./CardValue";
import styles from "./ValueLookup.module.css";

// "Check a card's value". On a phone the camera comes first: point it at the card and the shot
// takes itself, one AI read names the card and its condition, and the value comes up.
// Typing the card is the other way in. No deal search here, and no full grade.

/** "Charizard 4/102 Base Set" → name Charizard, number 4/102, set Base Set; "Umbreon #215" → number 215. */
export function parseCardQuery(input: string): { name: string; number: string | null; set: string | null } {
    const text = input.trim().replace(/\s+/g, " ");
    const fraction = text.match(/\b([a-z]*\d+[a-z]*)\s*\/\s*([a-z]*\d+[a-z]*)\b/i);
    const hash = fraction ? null : text.match(/#\s*([a-z]*\d+[a-z]*)\b/i);
    const number = fraction ? `${fraction[1]}/${fraction[2]}` : hash ? hash[1]! : null;
    const at = fraction?.index ?? hash?.index ?? -1;
    if (at < 0) return { name: text, number: null, set: null };
    const before = text.slice(0, at).trim(), after = text.slice(at + (fraction ?? hash)![0].length).trim();
    return { name: before || after, number, set: before && after ? after : null };
}

type Scan = { phase: "reading"; photo: CardPhoto } | { phase: "done"; photo: CardPhoto; result: CardScanResult } | { phase: "failed"; photo: CardPhoto | null; error: string };

export function ValueLookup({ onFindCheaper }: { onFindCheaper?: FindCheaper }) {
    const [text, setText] = useState("");
    const [card, setCard] = useState<ReturnType<typeof parseCardQuery> | null>(null);
    const [camera, setCamera] = useState(false);
    const [scan, setScan] = useState<Scan | null>(null);
    const fileInput = useRef<HTMLInputElement>(null), cameraInput = useRef<HTMLInputElement>(null);
    const abort = useRef<AbortController | null>(null);
    useEffect(() => () => abort.current?.abort(), []);

    function submit(event: FormEvent) {
        event.preventDefault();
        const parsed = parseCardQuery(text);
        if (parsed.name) { abort.current?.abort(); setScan(null); setCard(parsed); }
    }
    function startScan() {
        setCard(null);
        // A live camera needs a secure page; otherwise the phone's own camera app takes the photo.
        if (liveCameraAvailable()) setCamera(true); else cameraInput.current?.click();
    }
    async function read(photo: CardPhoto) {
        setCamera(false);
        abort.current?.abort();
        const controller = new AbortController();
        abort.current = controller;
        setScan({ phase: "reading", photo });
        try { setScan({ phase: "done", photo, result: await scanCardForValue(photo.dataUrl, controller.signal) }); }
        catch (reason) { if (!controller.signal.aborted) setScan({ phase: "failed", photo, error: reason instanceof Error ? reason.message : "The card couldn't be read. Try again." }); }
    }
    async function picked(files: FileList | null) {
        const file = files?.[0];
        if (!file) return;
        try { await read(await photoFromFile(file)); }
        catch (reason) { setScan({ phase: "failed", photo: null, error: reason instanceof Error ? reason.message : "That photo couldn't be opened." }); }
    }

    const result = scan?.phase === "done" ? scan.result : null;
    const reading = result?.reading;
    const suggestions: ValueSuggestion[] = result?.target ? [{ label: `From photo · ${targetLabel(result.target)}`, target: result.target }] : [];
    return <section className={styles.lookup} aria-labelledby="value-title">
        <input ref={fileInput} type="file" accept="image/*" hidden onChange={event => { void picked(event.target.files); event.target.value = ""; }} />
        <input ref={cameraInput} type="file" accept="image/*" capture="environment" hidden onChange={event => { void picked(event.target.files); event.target.value = ""; }} />
        {camera && <CameraCapture side="front" auto title="Scan a card" onCapture={photo => void read(photo)} onCancel={() => setCamera(false)}
            onUpload={() => { setCamera(false); fileInput.current?.click(); }} />}

        <h2 id="value-title">Check a card's value</h2>
        <p className={styles.lede}>Point your camera at the card and its value comes up: one number from recent eBay sales, checked against TCGplayer.</p>
        <button type="button" className={styles.scan} onClick={startScan}>
            <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8V6a2 2 0 0 1 2-2h2M16 4h2a2 2 0 0 1 2 2v2M20 16v2a2 2 0 0 1-2 2h-2M8 20H6a2 2 0 0 1-2-2v-2" /><rect x="8.5" y="7" width="7" height="10" rx="1.2" /></svg>
            <span><strong>{scan ? "Scan another card" : "Scan a card"}</strong><small>Hold it in the frame; the photo takes itself</small></span>
        </button>
        <form className={styles.form} onSubmit={submit} role="search">
            <label className={styles.field}>
                <span className={styles.srOnly}>Card</span>
                <input type="search" value={text} onChange={event => setText(event.target.value)} placeholder="Or type it: Charizard 4/102" autoComplete="off" enterKeyHint="search" />
            </label>
            <button type="submit" className={styles.submit} disabled={!text.trim()}>Check value</button>
        </form>

        {scan && <div className={styles.scanned} aria-live="polite">
            {scan.photo && <img src={scan.photo.dataUrl} alt="Your photo of the card" />}
            <div>
                {scan.phase === "reading" ? <><p className={styles.reading}>Reading the card…</p><p className={styles.small}>Name, number and condition from your photo</p></>
                    : scan.phase === "failed" ? <><p className={styles.problem} role="alert">{scan.error}</p>
                        <button type="button" className={styles.again} onClick={startScan}>Scan again</button></>
                    : <><p className={styles.reading}>{reading!.name}{reading!.number ? ` · ${reading!.number}` : ""}</p>
                        <p className={styles.small}>{[reading!.set, reading!.firstEdition && "1st Edition", reading!.slab ? `${reading!.slab.grader} ${reading!.slab.grade ?? ""} slab` : reading!.condition && `Looks ${reading!.condition} from the photo`].filter(Boolean).join(" · ")}</p></>}
            </div>
        </div>}
        {result && (result.options.length
            ? <CardValueLookup key={result.scanId} card={reading!} scanId={result.scanId} preset={result.options} suggestions={suggestions} onFindCheaper={onFindCheaper} />
            : <p className={styles.hint}>That card isn't in the price catalog. Try typing its name and number instead.</p>)}
        {card && <CardValueLookup key={JSON.stringify(card)} card={card} onFindCheaper={onFindCheaper} />}
        {!card && !scan && <p className={styles.hint}>Want the full grade? <strong>Grade a card</strong> takes the front, back and close-ups.</p>}
    </section>;
}
