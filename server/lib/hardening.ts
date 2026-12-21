import fs from "node:fs";
import type { RequestHandler } from "express";

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);

/**
 * The one public name the hosted app answers, from POKESCOUT_PUBLIC_ORIGIN (for example
 * https://pokescout.drewclark.io). It must be https with no path, port or wildcard; anything
 * else is ignored, so a typo cannot open the app wider.
 */
export function publicOrigin(env: NodeJS.ProcessEnv = process.env): URL | null {
    const value = env.POKESCOUT_PUBLIC_ORIGIN?.trim();
    if (!value) return null;
    try {
        const url = new URL(value);
        const plain = url.protocol === "https:" && !url.port && (url.pathname === "/" || url.pathname === "") && !url.search && !url.hash &&
            !url.username && !url.password && /^[a-z0-9.-]+$/.test(url.hostname) && url.hostname.includes(".");
        return plain ? new URL(url.origin) : null;
    } catch { return null; }
}

/** Requests the app answers: localhost, or the configured public name reached over https. */
export function allowedHost(hostname: string, protocol: string, env: NodeJS.ProcessEnv = process.env): boolean {
    if (LOCAL_HOSTS.has(hostname)) return true;
    const origin = publicOrigin(env);
    return !!origin && protocol === "https" && hostname === origin.hostname;
}

/**
 * Every request must be addressed to localhost, or to the one public name over https when
 * the app is hosted. Any other Host (DNS rebinding, the cloud's default address, a stray
 * proxy) is refused for every path, pages included.
 */
export const localHostOnly: RequestHandler = (req, res, next) => {
    let hostname = "";
    try { hostname = new URL(`http://${req.get("host") ?? ""}`).hostname; } catch { /* refused below */ }
    if (!allowedHost(hostname, req.protocol)) { res.status(421).type("text").set("Cache-Control", "no-store").send("Pokescout doesn't answer on this address."); return; }
    // Browsers keep separate cookies for 127.0.0.1 and localhost, so a page opened on the
    // numeric address would look signed out. Pages move to localhost; the API and the sign-in
    // returns (whose attempt cookie lives on the host that started them) are left alone.
    if (LOCAL_HOSTS.has(hostname) && hostname !== "localhost" && (req.method === "GET" || req.method === "HEAD") && !/^\/(api|account|ebay)\//.test(req.path)) {
        // nosemgrep: ajinabraham.njsscan.redirect.open_redirect.express_open_redirect -- the host is fixed to localhost
        res.redirect(308, `http://localhost:${req.socket.localPort}${req.originalUrl}`);
        return;
    }
    next();
};

/**
 * Where the server listens. Loopback always, except inside a container (Docker marks it with
 * /.dockerenv, the Pokescout image with /app/.container), where the port mapping or the cloud's
 * ingress needs 0.0.0.0.
 */
export function listenHost(env: NodeJS.ProcessEnv = process.env, inContainer = fs.existsSync("/.dockerenv") || fs.existsSync("/app/.container")): string {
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
            // same-origin, not no-referrer: other sites still get no referrer, and Azure's sign-in gate refuses
            // signed-in POSTs that carry no same-origin Referer.
            "Referrer-Policy": "same-origin",
            "Cross-Origin-Opener-Policy": "same-origin",
            "Permissions-Policy": "camera=(self), microphone=(), geolocation=(self), payment=(), usb=()",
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
