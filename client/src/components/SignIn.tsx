import { useState } from "react";
import { startGoogleSignIn } from "../api";
import styles from "./SignIn.module.css";

// Shown instead of the app while sign-in is required and nobody is signed in.
export function SignIn({ available, notice }: { available: boolean; notice?: string }) {
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);
    async function begin() {
        setBusy(true); setError(null);
        try { location.assign((await startGoogleSignIn()).authorizationUrl); }
        catch (reason) { setError(reason instanceof Error ? reason.message : "Sign-in could not start."); setBusy(false); }
    }
    return <section className={styles.panel} aria-labelledby="sign-in-title">
        <h2 id="sign-in-title" className={styles.title}>Find your card.<br />Find the best deal.</h2>
        <p className={styles.lede}>Sign in to search every copy on eBay, checked photo by photo.</p>
        {(notice || error) && <p className={styles.notice} role="status">{error ?? notice}</p>}
        <button type="button" className={styles.google} disabled={!available || busy} onClick={begin}>
            {busy ? "Opening Google…" : "Continue with Google"}
        </button>
        {!available && <p className={styles.quiet}>Sign-in is temporarily unavailable.</p>}
    </section>;
}
