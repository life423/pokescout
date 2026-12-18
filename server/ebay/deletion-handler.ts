import { createHash, createPublicKey, verify } from "node:crypto";
import { createSingleFlight } from "../lib/single-flight.ts";
import { fetchJson } from "../lib/http.ts";
import { getApplicationToken } from "./app-token.ts";

export const deletionPath = "/ebay/account-deletion";
type PublicKey = { key: string; algorithm: string; digest: string };
export type DeletionOptions = {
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

export function deletionHandler({ endpoint, verificationToken, accept, wake, loadKey = productionKey }: DeletionOptions) {
    if (!URL.canParse(endpoint)) throw new Error("Set EBAY_DELETION_ENDPOINT to the registered HTTPS URL.");
    const url = new URL(endpoint);
    if (url.protocol !== "https:" || url.username || url.password || url.pathname !== deletionPath ||
        url.search || url.hash || url.href !== endpoint || !/^[a-zA-Z0-9_-]{32,80}$/.test(verificationToken))
        throw new Error("Invalid eBay deletion endpoint or verification token.");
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

    function challenge(code: unknown) {
        if (typeof code !== "string" || !code.trim() || code.length > 1024) return null;
        return { challengeResponse: createHash("sha256").update(code).update(verificationToken).update(endpoint).digest("hex") };
    }

    async function receive(raw: Buffer, header?: string) {
        const sig = signature(header);
        if (!sig) return 412;
        if (!Buffer.isBuffer(raw)) return 415;
        if (raw.length > 32768) return 413;
        const trusted = await signingKey(sig.kid);
        if (trusted.digest !== sig.digest || !verify(trusted.digest, raw, trusted.key, sig.bytes)) return 412;
        let event;
        try { event = JSON.parse(raw.toString("utf8")); }
        catch { return 400; }
        const { notificationId, data } = event?.notification ?? {};
        if (event?.metadata?.topic !== "MARKETPLACE_ACCOUNT_DELETION" || event.metadata.schemaVersion !== "1.0" ||
            typeof notificationId !== "string" || !notificationId.trim() || notificationId.length > 256 ||
            typeof data?.username !== "string" || !data.username.trim()) return 400;
        // Acknowledge only after verified work is durable. No raw payloads in logs.
        const added = await accept(notificationId, data);
        if (added) wake();
        return 202;
    }
    return { challenge, receive };
}
