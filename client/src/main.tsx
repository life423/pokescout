import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { PageBoundary } from "./components/common/PageBoundary";
import { SNIPER_SHOWN } from "./sniper/shown.ts";
import { readTextZoom } from "./text-zoom.ts";
import "./styles/tokens.css";
import "./styles/base.css";

readTextZoom();
const url = new URL(location.href);
const ebayResult = url.searchParams.get("ebay_connection");
const ebayReturnNotice = ebayResult === "declined" ? "You declined the eBay connection."
    : ebayResult === "failed" ? "eBay sign-in could not finish. You can start again below." : undefined;
if (ebayResult !== null) {
    url.searchParams.delete("ebay_connection");
    if (SNIPER_SHOWN) url.searchParams.set("view", "sniper");
    history.replaceState(history.state, "", url);
}
const signInResult = url.searchParams.get("signin");
const signInNotice = signInResult === "declined" ? "Sign-in was cancelled. You can try again whenever you're ready."
    : signInResult === "private" ? "That Google account isn't the owner's, so it can't sign in."
    : signInResult === "failed" ? "Sign-in couldn't finish. Please try again." : undefined;
if (signInResult !== null) { url.searchParams.delete("signin"); history.replaceState(history.state, "", url); }
createRoot(document.getElementById("root")!).render(
    <StrictMode>
        <PageBoundary whole><App ebayReturnNotice={ebayReturnNotice} signInNotice={signInNotice} /></PageBoundary>
    </StrictMode>
);

// Pokemon Flipper doesn't use a service worker. One left on this address by
// another project serves stale files and stale API answers, so remove it,
// clear its caches, and reload once, clean.
if ("serviceWorker" in navigator) {
    void navigator.serviceWorker.getRegistrations().then(async (registrations) => {
        if (registrations.length === 0) return;

        await Promise.all(registrations.map((registration) => registration.unregister()));

        if ("caches" in window) {
            const names = await caches.keys();
            await Promise.all(names.map((name) => caches.delete(name)));
        }

        location.reload();
    });
}
