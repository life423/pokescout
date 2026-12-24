import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { DEFAULT_SHIPPING_PLACE } from "../../../../shared/shipping-zip.ts";
import { useBack } from "../../back.ts";
import { persistShippingZip } from "../account/ShippingDestination";
import styles from "./ZipPrompt.module.css";

interface ZipPlace { zip: string; city: string; state: string }
const HEADERS = { "Content-Type": "application/json", "X-Pokemon-Flipper": "1" };
// Both lookups run on our own server against its copy of the ZIP list; no outside service sees the ZIP or the location.
async function lookupZip(zip: string): Promise<ZipPlace | null> {
    const response = await fetch(`/api/zip/${zip}`, { headers: HEADERS }).catch(() => null);
    return response?.ok ? response.json() : null;
}
async function zipNear(lat: number, lon: number): Promise<ZipPlace | null> {
    const response = await fetch("/api/zip/nearest", { method: "POST", headers: HEADERS, body: JSON.stringify({ lat, lon }) }).catch(() => null);
    return response?.ok ? response.json() : null;
}

/** Asks for the delivery ZIP right where the search is: a popover under the search box on a computer, a bottom sheet on a phone.
 * Five digits save it on their own (Enter and Save work too), then it closes. The starting ZIP is already filled in and selected, so typing replaces it. */
export function ZipPrompt({ current, isDefault = false, returnFocus, onClose }: { current: string | null; isDefault?: boolean;
    /** Gets the focus back on closing when the button that opened this is gone. */ returnFocus?: RefObject<HTMLElement | null>; onClose: () => void }) {
    const id = useId();
    const input = useRef<HTMLInputElement>(null);
    const [zip, setZip] = useState(current ?? "");
    const [state, setState] = useState<"idle" | "locating" | "saving" | "saved" | "error" | "noLocation">("idle");
    const [place, setPlace] = useState<ZipPlace | null>(null);
    useEffect(() => {
        const opener = document.activeElement;
        input.current?.focus(); input.current?.select();
        return () => {
            // Someone who has already moved on to another field keeps their place.
            if (document.activeElement && document.activeElement !== document.body) return;
            const target = opener instanceof HTMLElement && opener !== document.body && opener.isConnected ? opener : returnFocus?.current;
            target?.focus({ preventScroll: true });
        };
    }, []);
    useBack(true, onClose);
    useEffect(() => {
        const key = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
        document.addEventListener("keydown", key);
        return () => document.removeEventListener("keydown", key);
    }, [onClose]);
    async function save(value: string, known?: ZipPlace | null) {
        if (state === "saving" || state === "saved" || !/^\d{5}$/.test(value)) return;
        if (value === current && !isDefault) { onClose(); return; }
        setState("saving");
        try {
            const [, found] = await Promise.all([persistShippingZip(value), known ?? lookupZip(value)]);
            setPlace(found); setState("saved");
            setTimeout(onClose, found ? 700 : 450);
        } catch { setState("error"); }
    }
    function locate() {
        if (!navigator.geolocation || state === "locating" || state === "saving" || state === "saved") return;
        setState("locating");
        navigator.geolocation.getCurrentPosition(async position => {
            const found = await zipNear(position.coords.latitude, position.coords.longitude);
            if (!found) { setState("noLocation"); return; }
            setZip(found.zip); setState("idle"); void save(found.zip, found);
        }, () => setState("noLocation"), { timeout: 10000, maximumAge: 600000 });
    }
    const locked = state === "saving" || state === "saved" || state === "locating";
    return <>
        <div className={styles.scrim} onClick={onClose} aria-hidden="true" />
        <div className={styles.prompt} role="dialog" aria-labelledby={`${id}-title`}>
            <p id={`${id}-title`} className={styles.title}>Where should it ship?</p>
            <p className={styles.sub}>{isDefault ? `Priced to ${DEFAULT_SHIPPING_PLACE} until you enter yours.` : "So every total includes shipping."}</p>
            <div className={styles.row}>
                <input ref={input} id={`${id}-zip`} aria-label="ZIP code" type="text" inputMode="numeric" autoComplete="postal-code" maxLength={5} pattern="\d{5}"
                    placeholder="ZIP code" value={zip} disabled={locked} aria-invalid={state === "error" || undefined}
                    onChange={event => { const value = event.target.value.replace(/\D/g, "").slice(0, 5); setZip(value); setState("idle"); if (value.length === 5) void save(value); }}
                    onKeyDown={event => { if (event.key === "Enter") { event.preventDefault(); event.stopPropagation(); void save(zip); } }} />
                <button type="button" className={styles.save} disabled={zip.length !== 5 || locked} onClick={() => void save(zip)}>Save</button>
            </div>
            <p className={styles.status} role="status" data-state={state}>
                {state === "saved" ? (place ? `✓ ${place.city}, ${place.state}` : `✓ Ships to ${zip}`) : state === "error" ? "That didn't save. Try again."
                    : state === "saving" ? "Saving…" : state === "locating" ? "Finding your ZIP…" : state === "noLocation" ? "Type your ZIP instead." : "\u00a0"}
            </p>
            <div className={styles.actions}>
                {"geolocation" in navigator && <button type="button" className={styles.locate} disabled={locked} onClick={locate}>
                    <svg aria-hidden="true" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="4" /><path d="M12 2v3M12 19v3M2 12h3M19 12h3" /></svg>Use my location</button>}
            </div>
        </div>
    </>;
}
