import { useState } from "react";
import { startGoogleSignIn } from "../api";
import styles from "./SignIn.module.css";

// The sign-in panel: the whole page while signed out, and the header's Sign in drawer.
export function SignIn({ available, notice }: { available: boolean; notice?: string }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    async function begin() {
        setBusy(true); setError(null);
        try { location.assign((await startGoogleSignIn()).authorizationUrl); }
        catch (reason) { setError(reason instanceof Error ? reason.message : "Sign-in could not start."); setBusy(false); }
    }
    return <div className={styles.panel}>
        <p className={styles.lede}>Pokescout is private. Sign in with the owner's Google account to continue.</p>
        {(notice || error) && <p className={styles.notice} role="status">{error ?? notice}</p>}
        <button type="button" className={styles.google} disabled={!available || busy} onClick={begin}>
            {busy ? "Opening Google…" : "Continue with Google"}
        </button>
        {!available && <p className={styles.quiet}>Sign-in is temporarily unavailable.</p>}
        <p className={styles.agree}>By continuing, you agree to the <a href="/terms">Terms of Service</a> and <a href="/privacy">Privacy Policy</a>, including that photos you grade are kept to improve Pokescout's grading.</p>
    </div>;
}
