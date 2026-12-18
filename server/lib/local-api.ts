import type { RequestHandler } from "express";

const LOCAL_HOSTS = ["localhost", "127.0.0.1", "[::1]"];

/**
 * Hostnames besides localhost that may serve the app, such as the https tunnel the
 * phone app reaches the PC through. POKESCOUT_PUBLIC_HOSTS is a comma list; an entry
 * like "*.trycloudflare.com" allows any one-level name under that domain.
 */
export function publicHosts(env: NodeJS.ProcessEnv = process.env): string[] {
    return (env.POKESCOUT_PUBLIC_HOSTS ?? "").split(",").map(host => host.trim().toLowerCase()).filter(Boolean);
}

/** A request that arrived for localhost, not through a tunnel or public name. */
export function isLocalRequest(hostHeader: string | undefined): boolean {
    try { return LOCAL_HOSTS.includes(new URL(`http://${hostHeader}`).hostname); }
    catch { return false; }
}

export function isPublicHost(hostname: string, hosts = publicHosts()): boolean {
    const name = hostname.toLowerCase();
    return hosts.some(host => {
        if (!host.startsWith("*.")) return name === host;
        const suffix = host.slice(1), label = name.endsWith(suffix) ? name.slice(0, -suffix.length) : "";
        return label.length > 0 && !label.includes(".");
    });
}

// A website in another tab must not be able to spend the local app's API keys
// through a simple cross-origin GET, form or DNS-rebinding request. The marker
// is not a secret: browsers require a successful preflight to send it cross-origin.
// A public host is served over https only, through a tunnel that sets the protocol.
export const localApi: RequestHandler = (req, res, next) => {
    let host: URL;
    try { host = new URL(`http://${req.get("host")}`); }
    catch { res.status(403).json({ error: "Use the local app to make this request." }); return; }
    const origin = req.get("origin");
    const local = LOCAL_HOSTS.includes(host.hostname);
    const trustedHost = local || req.protocol === "https" && isPublicHost(host.hostname);
    const trustedOrigin = !origin || origin === `${req.protocol}://${host.host}`;
    if (!trustedHost || !trustedOrigin || req.get("sec-fetch-site") === "cross-site" || req.get("x-pokemon-flipper") !== "1") {
        res.status(403).json({ error: "This API is available through the local Pokémon Flipper app. Reload the app and try again." });
        return;
    }
    next();
};
