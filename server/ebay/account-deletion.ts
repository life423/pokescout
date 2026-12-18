import { createHash, createPublicKey, verify } from "node:crypto";
import express, { type ErrorRequestHandler } from "express";
import { createSingleFlight } from "../lib/single-flight.ts";
import { fetchJson } from "../lib/http.ts";
import { getApplicationToken } from "./api.ts";

export const deletionPath = "/ebay/account-deletion";
type PublicKey = { key: string; algorithm: string; digest: string };
type Options = {
    endpoint: string;
    verificationToken: string;
    accept: (id: string, data: Record<string, unknown>) => Promise<boolean>;
    wake: () => void;
    loadKey?: (kid: string) => Promise<PublicKey>;
};

async function productionKey(kid: string): Promise<PublicKey> {
    const token = await getApplicationToken("production");
    const { response, body } = await fetchJson("https://api.ebay.com/commerce/notification/v1/public_key/" + encodeURIComponent(kid), {
        redirect: "error", headers: { Authorization: "Bearer " + token, Accept: "application/json" },
    }, { service: "eBay public key", timeoutMs: 5000 });
    if (!response.ok) throw new Error("eBay signing key unavailable.");
    return body;
}

function signature(header: string | undefined) {
    if (!header || header.length > 2048 || !/^[A-Za-z0-9+/]+=*$/.test(header)) return null;
    try {
        const { alg, digest, kid, signature } = JSON.parse(Buffer.from(header, "base64").toString("utf8"));
        if (typeof alg !== "string" || alg.toUpperCase() !== "ECDSA" || !["SHA1", "SHA256"].includes(digest) ||
            typeof kid !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(kid) ||
            typeof signature !== "string" || !/^[a-zA-Z0-9+/]{64,256}={0,2}$/.test(signature)) return null;
        return { digest, kid, bytes: Buffer.from(signature, "base64") };
    } catch { return null; }
}

export function deletionReceiver({ endpoint, verificationToken, accept, wake, loadKey = productionKey }: Options) {
    if (!URL.canParse(endpoint)) throw new Error("Set EBAY_DELETION_ENDPOINT to the registered HTTPS URL.");
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== deletionPath ||
        url.search || url.hash || url.href !== endpoint || !/^[a-zA-Z0-9_-]{32,80}$/.test(verificationToken))
        throw new Error("Invalid eBay deletion endpoint or verification token.");
    const app = express();
    app.disable("x-powered-by");
    app.enable("strict routing");
    app.enable("case sensitive routing");
    app.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
    app.get(deletionPath, (req, res) => {
        const code = req.query.challenge_code;
        if (typeof code !== "string" || !code.trim() || code.length > 1024) return res.sendStatus(400);
        const challengeResponse = createHash("sha256").update(code).update(verificationToken).update(endpoint).digest("hex");
        return res.json({ challengeResponse });
    });

    const keys = new Map<string, { key: ReturnType<typeof createPublicKey>; digest: string; until: number }>();
    const share = createSingleFlight();
    let windowStart = Date.now(), misses = 0;
    function signingKey(kid: string) {
        return share(kid, async () => {
            const at = Date.now(), cached = keys.get(kid);
            if (cached && cached.until > at) return cached;
            // Bogus key IDs must not turn this public URL into an unbounded API client.
            if (at - windowStart >= 60_000) { windowStart = at; misses = 0; }
            if (++misses > 12) throw new Error("Too many signing key lookups.");
            const result = await loadKey(kid);
            if (result.algorithm?.toUpperCase() !== "ECDSA" || !["SHA1", "SHA256"].includes(result.digest))
                throw new Error("Unsupported eBay signing key.");
            const key = createPublicKey(result.key.replace(/[\r\n]/g, "").replace("-----BEGIN PUBLIC KEY-----", "-----BEGIN PUBLIC KEY-----\n")
                .replace("-----END PUBLIC KEY-----", "\n-----END PUBLIC KEY-----"));
            if (key.asymmetricKeyType !== "ec") throw new Error("Unexpected eBay key type.");
            const entry = { key, digest: result.digest, until: at + 3600_000 };
            if (keys.size >= 32) keys.delete(keys.keys().next().value!);
            keys.set(kid, entry);
            return entry;
        });
    }

    app.post(deletionPath, express.raw({ type: "application/json", limit: "32kb", inflate: false }), async (req, res) => {
        const sig = signature(req.get("X-EBAY-SIGNATURE"));
        if (!sig) return res.sendStatus(412);
        if (!Buffer.isBuffer(req.body)) return res.sendStatus(415);
        const raw = req.body;
        const trusted = await signingKey(sig.kid);
        if (trusted.digest !== sig.digest || !verify(trusted.digest, raw, trusted.key, sig.bytes)) return res.sendStatus(412);
        let event;
        try { event = JSON.parse(raw.toString("utf8")); }
        catch { return res.sendStatus(400); }
        const { notificationId, data } = event?.notification ?? {};
        if (event?.metadata?.topic !== "MARKETPLACE_ACCOUNT_DELETION" || event.metadata.schemaVersion !== "1.0" ||
            typeof notificationId !== "string" || !notificationId.trim() || notificationId.length > 256 ||
            typeof data?.username !== "string" || !data.username.trim()) return res.sendStatus(400);
        // Acknowledge only after verified work is on disk. No raw payloads in logs.
        const added = await accept(notificationId, data);
        res.sendStatus(202);
        if (added) wake();
    });
    app.use((_req, res) => { res.sendStatus(404); });
    const unavailable: ErrorRequestHandler = (error, _req, res, _next) => {
        const status = [400, 413, 415].includes(error?.status) ? error.status : 503;
        res.sendStatus(status);
    };
    app.use(unavailable);
    return app;
}
