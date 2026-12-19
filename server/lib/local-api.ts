import type { RequestHandler } from "express";
import { allowedHost } from "./hardening.ts";

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/** A request that arrived for localhost. The app answers no other name (see localHostOnly). */
export function isLocalRequest(hostHeader: string | undefined): boolean {
    try { return LOCAL_HOSTS.includes(new URL(`http://${hostHeader}`).hostname); }
    catch { return false; }
}

// A website in another tab must not be able to spend the local app's API keys
// through a simple cross-origin GET, form or DNS-rebinding request. The marker
// is not a secret: browsers require a successful preflight to send it cross-origin.
export const localApi: RequestHandler = (req, res, next) => {
    let host: URL;
    try { host = new URL(`http://${req.get("host")}`); }
    catch { res.status(403).json({ error: "Use the local app to make this request." }); return; }
    const origin = req.get("origin");
    const trustedHost = allowedHost(host.hostname, req.protocol);
    const trustedOrigin = !origin || origin === `${req.protocol}://${host.host}`;
    if (!trustedHost || !trustedOrigin || req.get("sec-fetch-site") === "cross-site" || req.get("x-pokemon-flipper") !== "1") {
        res.status(403).json({ error: "This API is available through the local Pokémon Flipper app. Reload the app and try again." });
        return;
    }
    next();
};
