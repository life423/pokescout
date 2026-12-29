import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { scanCardForValue, scanSearchText, type CardScanResult, type PrintingOption } from "../../api";
import { liveCameraAvailable, photoFromFile, type CardPhoto } from "../../photo-capture.ts";
import { CameraCapture } from "../value/CameraCapture";
import { ScanButton } from "../value/ScanButton";
import { editionLabels, finishLabels, scannedGrade } from "./search-fields.ts";
import styles from "./FindScan.module.css";

/** Only identifies a card. Find is still the only way to submit the deal search. */
export function FindScan({ slot, again, large, setLarge, onRead, onMiss, onPick }: {
    slot: HTMLDivElement | null; again: boolean; large: boolean; setLarge: (large: boolean) => void;
    onRead: () => void; onMiss: (name: string, result: CardScanResult) => void; onPick: (card: PrintingOption, target: CardScanResult["target"]) => void;
}) {
    const [camera, setCamera] = useState(false);
    const [reading, setReading] = useState(false);
    const [error, setError] = useState("");
    const [choices, setChoices] = useState<CardScanResult | null>(null);
    const row = useRef<HTMLDivElement>(null);
    const capture = useRef<HTMLInputElement>(null);
    const upload = useRef<HTMLInputElement>(null);
    const active = useRef<AbortController | null>(null);
    useEffect(() => () => active.current?.abort(), []);
    const focus = () => requestAnimationFrame(() => row.current?.querySelector("button")?.focus({ preventScroll: true }));
    function start() {
        setLarge(true);
        if (liveCameraAvailable()) setCamera(true);
        else capture.current?.click();
    }
    async function read(source: CardPhoto | File) {
        onRead();
        setCamera(false);
        setError("");
        setChoices(null);
        active.current?.abort();
        const request = active.current = new AbortController();
        setReading(true);
        focus();
        try {
            const photo = source instanceof File ? await photoFromFile(source) : source;
            if (request.signal.aborted) return;
            const result = await scanCardForValue(photo.dataUrl, request.signal);
            if (request.signal.aborted) return;
            if (result.reading.slab && !scannedGrade(result.target)) {
                setError("Check the grading company and grade on the label. Find supports PSA, CGC and BGS.");
                return;
            }
            if (!result.options.length) {
                onMiss(scanSearchText(result), result);
                setError("No match found. Check the set and full number at the bottom of the card, then edit the search or scan again.");
            }
            else if (result.options.length === 1 && !result.otherSet) onPick(result.options[0]!, result.target);
            else setChoices(result);
        } catch (reason) {
            if (!request.signal.aborted) setError(reason instanceof Error ? reason.message : "Couldn’t read the card. Try again.");
        } finally {
            if (!request.signal.aborted) { setReading(false); focus(); }
        }
    }
    function picked(input: HTMLInputElement) {
        const file = input.files?.[0];
        input.value = "";
        if (file) void read(file);
    }

    const content = <div className={large ? styles.large : styles.tray} ref={row}>
        {error && <p role="alert">{error}</p>}
        {choices && <div role="group" aria-label="Choose a printing" className={styles.choices}>
            <strong>{choices.otherSet ? "Different set detected. Check the match." : "Which printing?"}</strong>
            {choices.options.map((card, index) => <button type="button" key={index} onClick={() => { setChoices(null); onPick(card, choices.target); }}>
                {card.image && <img src={card.image} alt="" loading="lazy" />}
                <span>{card.name} · {card.number}<small>{[card.set, card.firstEdition ? "1st Edition" : card.edition && editionLabels[card.edition], finishLabels[card.finish]].filter(Boolean).join(" · ")}</small></span>
            </button>)}
        </div>}
        {reading ? <div className={styles.line}><span role="status">Reading card…</span>
            <button type="button" onClick={() => { active.current?.abort(); setReading(false); focus(); }}>Cancel</button></div>
            : large ? <ScanButton small={false} again={again || !!choices || !!error} onScan={start} onMinimize={() => { setLarge(false); focus(); }} />
            : <div className={styles.line}>
                <button type="button" className={styles.scan} onClick={start}>
                    <svg viewBox="0 0 24 24" aria-hidden="true">
                        <path d="M4 8V4h4m8 0h4v4m0 8v4h-4M8 20H4v-4" />
                        <rect x="8.5" y="7" width="7" height="10" rx="1" />
                    </svg>
                    {choices || error ? "Scan again" : "Scan a card"}
                </button>
                <button type="button" onClick={start} aria-label="Camera"><span className={styles.camera}>Camera ›</span></button>
            </div>}
    </div>;
    // Keep the same upload and camera session when the controls move outside the search box.
    return <>
        <input type="file" accept="image/*" hidden ref={capture} capture="environment" onChange={e => picked(e.currentTarget)} />
        <input type="file" accept="image/*" hidden ref={upload} onChange={e => picked(e.currentTarget)} />
        {camera && createPortal(<CameraCapture side="front" auto title="Scan a card" onCapture={photo => void read(photo)}
            onCancel={() => { setCamera(false); focus(); }} onUpload={() => { setCamera(false); upload.current?.click(); }} />, document.body)}
        {large && slot ? createPortal(content, slot) : content}
    </>;
}
