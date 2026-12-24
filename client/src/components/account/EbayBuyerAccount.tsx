import { useCallback, useEffect, useRef, useState } from "react";
import type { BuyerAccount, BuyerEnvironment } from "../../../../shared/ebay-connection.ts";
import { disconnectBuyerAccount, fetchBuyerAccount, startBuyerConnection } from "../../api";
import styles from "./EbayBuyerAccount.module.css";
import { StatusIcon } from "../common/StatusIcon";

export function EbayBuyerAccount({ returnNotice, environment, signInFirst = false, onSignInNeeded }: {
    returnNotice?: string;
    environment: BuyerEnvironment;
    /** Signing in is the page's next step, so its button is the filled one. */
    signInFirst?: boolean;
    /** Whether eBay is ready to sign in to and isn't connected yet; false too when that can't be checked. */
    onSignInNeeded?: (needed: boolean) => void;
}) {
    const [account, setAccount] = useState<BuyerAccount | null>(null);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState("");
    const [notice, setNotice] = useState(returnNotice ?? "");
    const request = useRef<AbortController | null>(null);
    const refresh = useCallback(async () => {
        request.current?.abort();
        const controller = new AbortController();
        request.current = controller;
        try {
            const result = await fetchBuyerAccount(controller.signal, environment);
            if (!controller.signal.aborted) { setAccount(result); setError(""); }
        } catch {
            if (!controller.signal.aborted) setError("We couldn’t check your eBay connection. Try again.");
        }
    }, [environment]);
    useEffect(() => {
        void refresh();
        return () => request.current?.abort();
    }, [refresh]);

    useEffect(() => {
        if (account) onSignInNeeded?.(account.configured && !account.connected);
        else if (error) onSignInNeeded?.(false);
    }, [account, error, onSignInNeeded]);

    async function change() {
        if (!account || busy) return;
        request.current?.abort();
        setBusy(true); setError(""); setNotice("");
        try {
            if (account.connected) {
                const result = await disconnectBuyerAccount(environment);
                setAccount(result);
            } else {
                const { authorizationUrl } = await startBuyerConnection(environment);
                const url = new URL(authorizationUrl);
                if (url.origin !== (environment === "sandbox" ? "https://auth.sandbox.ebay.com" : "https://auth.ebay.com") || url.pathname !== "/oauth2/authorize" || url.username || url.password) {
                    throw new Error("Invalid eBay authorization URL");
                }
                window.location.assign(url.href);
            }
        } catch {
            if (account.connected) {
                // Revocation can fail after the app has already removed the local grant.
                setAccount(null);
                await refresh();
                setError("We couldn’t confirm that eBay revoked access. You can check your app permissions on eBay.");
            } else {
                setError("We couldn’t open eBay sign-in. Try again in a moment.");
            }
        } finally { setBusy(false); }
    }

    return <section className={styles.planner} aria-label="eBay account">
        {notice && <p role="status">{notice}</p>}
        <div className={styles.account}>
            <div>
                <strong>{environment === "sandbox" ? "eBay Sandbox account" : "eBay account"}</strong>
                {account?.connected && <span className={styles.accountStatus}>Connected</span>}
                {account && !account.connected && (account.configured
                    ? <p>Sign in securely on eBay to link your account.</p>
                    : <p>Sign-in is unavailable for this eBay environment.</p>)}
            </div>
            {account && (account.connected || account.configured) && <button type="button" disabled={busy}
                className={signInFirst && !account.connected ? styles.primary : styles.secondary} onClick={() => void change()}>
                {busy ? "Please wait…" : account.connected ? "Disconnect eBay" : "Sign in with eBay"}
            </button>}
        </div>
        {!account && !error && <p role="status">Checking your eBay connection…</p>}
        {error && <div className={styles.error}><p role="alert" className={styles.failure}><StatusIcon tone="error" />{error}</p>
            <button type="button" className={styles.secondary} disabled={busy} onClick={() => void refresh()}>Check connection</button>
        </div>}
    </section>;
}
