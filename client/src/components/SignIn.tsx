import { useState } from "react";
import { startGoogleSignIn } from "../api";
import styles from "./SignIn.module.css";

// The sign-in panel, opened from Find deals or the header's Sign in button.
export function SignIn({ available, notice }: { available: boolean; notice?: string }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    async function begin() {
        setBusy(true); setError(null);
        try { location.assign((await startGoogleSignIn()).authorizationUrl); }
        catch (reason) { setError(reason instanceof Error ? reason.message : "Sign-in could not start."); setBusy(false); }
    }
    return <div className={styles.panel}>
        <p className={styles.lede}>Every account gets one free search a day. Your search starts as soon as you're back.</p>
        {(notice || error) && <p className={styles.notice} role="status">{error ?? notice}</p>}
        <button type="button" className={styles.google} disabled={!available || busy} onClick={begin}>
            {busy ? "Opening Google…" : "Continue with Google"}
        </button>
        {!available && <p className={styles.quiet}>Sign-in is temporarily unavailable.</p>}
    </div>;
}
