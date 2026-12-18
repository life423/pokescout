import fs from "node:fs";
import type { RequestHandler } from "express";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * Every request must be addressed to localhost. The server listens on loopback only,
 * so another Host can arrive only through DNS rebinding or a proxy someone set up; both
 * are refused for every path, pages included.
 */
export const localHostOnly: RequestHandler = (req, res, next) => {
    let hostname = "";
    try { hostname = new URL(`http://${req.get("host") ?? ""}`).hostname; } catch { /* refused below */ }
    if (!LOCAL_HOSTS.has(hostname)) { res.status(421).type("text").set("Cache-Control", "no-store").send("Pokescout only answers on localhost."); return; }
    // Browsers keep separate cookies for 127.0.0.1 and localhost, so a page opened on the
    // numeric address would look signed out. Pages move to localhost; the API and the sign-in
    // returns (whose attempt cookie lives on the host that started them) are left alone.
    if (hostname !== "localhost" && (req.method === "GET" || req.method === "HEAD") && !/^\/(api|account|ebay)\//.test(req.path)) {
        // nosemgrep: ajinabraham.njsscan.redirect.open_redirect.express_open_redirect -- the host is fixed to localhost
        res.redirect(308, `http://localhost:${req.socket.localPort}${req.originalUrl}`);
        return;
    }
    next();
};

/**
 * Where the server listens. Loopback always, except inside a container, where Docker's
 * port mapping (bound to 127.0.0.1 on the host, see docker-compose.yml) needs 0.0.0.0.
 */
export function listenHost(env: NodeJS.ProcessEnv = process.env, inContainer = fs.existsSync("/.dockerenv")): string {
    const requested = env.POKESCOUT_LISTEN_HOST?.trim();
    if (!requested || requested === "127.0.0.1") return "127.0.0.1";
    if (requested === "0.0.0.0" && inContainer) return "0.0.0.0";
    throw new Error("POKESCOUT_LISTEN_HOST may only be 0.0.0.0 inside a container; the app never listens on the network.");
}

const CSP = [
    "default-src 'self'",
    "script-src 'self'",
    // React sets style attributes; the font stylesheet comes from Google Fonts.
    "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
    "font-src 'self' https://fonts.gstatic.com",
    // Listing photos, card art and the Google profile photo come from many https hosts.
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "form-action 'self'",
    "frame-ancestors 'none'",
].join("; ");

/** Browser protections for every response. The content policy applies to the built client, not Vite's dev server. */
export function securityHeaders({ contentPolicy }: { contentPolicy: boolean }): RequestHandler {
    return (_req, res, next) => {
        res.set({
            "X-Content-Type-Options": "nosniff",
            "X-Frame-Options": "DENY",
            "Referrer-Policy": "no-referrer",
            "Cross-Origin-Opener-Policy": "same-origin",
            "Permissions-Policy": "camera=(self), microphone=(), geolocation=(), payment=(), usb=()",
            ...(contentPolicy && { "Content-Security-Policy": CSP }),
        });
        next();
    };
}

/**
 * A fixed-window request limit per client address: a backstop behind sign-in and the
 * daily spend caps, so a stuck page or a script cannot hammer the paid providers.
 */
export function rateLimit({ windowMs, max, now = Date.now }: { windowMs: number; max: number; now?: () => number }): RequestHandler {
    const windows = new Map<string, { start: number; count: number }>();
    return (req, res, next) => {
        const at = now(), key = req.ip ?? "unknown";
        let window = windows.get(key);
        if (!window || at - window.start >= windowMs) {
            if (windows.size > 10_000) windows.clear();
            window = { start: at, count: 0 };
            windows.set(key, window);
        }
        if (++window.count > max) {
            res.set({ "Retry-After": String(Math.ceil((window.start + windowMs - at) / 1000)), "Cache-Control": "no-store" })
                .status(429).json({ error: "Too many requests. Wait a minute and try again.", code: "RATE_LIMITED" });
            return;
        }
        next();
    };
}
