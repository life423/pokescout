import { useEffect, useRef, useState } from "react";
import styles from "./SignIn.module.css";

// The sign-in panel: the whole page while signed out, and the header's Sign in drawer.
export function SignIn({ available, notice }: { available: boolean; notice?: string }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const timer = useRef<number | null>(null);
    const clear = () => {
        if (timer.current !== null) { window.clearTimeout(timer.current); timer.current = null; }
        setBusy(false);
    };
    useEffect(() => {
        // Recover if Back restores this page from bfcache or if an external window took focus.
        const onPageShow = () => clear();
        const onVisible = () => { if (document.visibilityState === "visible") clear(); };
        window.addEventListener("pageshow", onPageShow);
        document.addEventListener("visibilitychange", onVisible);
        return () => {
            window.removeEventListener("pageshow", onPageShow);
            document.removeEventListener("visibilitychange", onVisible);
            clear();
        };
    }, []);
    function begin() {
        setBusy(true); setError(null);
        if (timer.current !== null) window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => {
            timer.current = null;
            setBusy(false);
            setError("Google sign-in didn't open in this tab. Try again, or open Pokescout directly in your browser.");
        }, 4000);
    }
    return <div className={styles.panel}>
        <p className={styles.lede}>Pokescout is private. Sign in with the owner's Google account to continue.</p>
        {(notice || error) && <p className={styles.notice} role="status">{error ?? notice}</p>}
        {available ? <a href="/account/google/start" className={styles.google} aria-disabled={busy || undefined} onClick={event => { if (busy) { event.preventDefault(); return; } begin(); }}>
            {busy ? "Opening Google…" : "Continue with Google"}
        </a> : <button type="button" className={styles.google} disabled>Continue with Google</button>}
        {!available && <p className={styles.quiet}>Sign-in is temporarily unavailable.</p>}
        <p className={styles.agree}>By continuing, you agree to the <a href="/terms">Terms of Service</a> and <a href="/privacy">Privacy Policy</a>.</p>
    </div>;
}
