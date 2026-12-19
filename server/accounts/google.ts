import { createHash, createPublicKey, randomBytes, verify, type webcrypto } from "node:crypto";
export type GoogleKey = webcrypto.JsonWebKey & { kid?: string };

// Google sign-in, server side: authorization code flow with PKCE, state and nonce.
// The ID token arrives straight from Google's token endpoint over TLS, so its
// issuer, audience, expiry, nonce and verified email are checked here; its
// signature check is optional for that channel (OpenID Connect Core 3.1.3.7).
// The Android app signs in with Google's own sign-in sheet instead and sends its ID token here,
// so that token's signature is checked against Google's published keys (verifiedAppIdentity).
const AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const KEYS = "https://www.googleapis.com/oauth2/v3/certs";

export interface GoogleSettings { clientId: string; clientSecret: string }
export interface GoogleIdentity { subject: string; email: string; name: string | null; picture?: string | null }
export class GoogleSignInError extends Error {}

export function googleSettings(env: NodeJS.ProcessEnv = process.env): GoogleSettings | null {
    const clientId = env.GOOGLE_CLIENT_ID?.trim(), clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
    return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function newAttempt() {
    const verifier = randomBytes(32).toString("base64url");
    return { state: randomBytes(32).toString("base64url"), nonce: randomBytes(16).toString("base64url"), verifier,
        challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function authorizationUrl(settings: GoogleSettings, attempt: ReturnType<typeof newAttempt>, redirectUri: string): string {
    const params = new URLSearchParams({ client_id: settings.clientId, redirect_uri: redirectUri, response_type: "code",
        scope: "openid email profile", state: attempt.state, nonce: attempt.nonce,
        code_challenge: attempt.challenge, code_challenge_method: "S256", prompt: "select_account" });
    return `${AUTHORIZE}?${params}`;
}

function payload(idToken: string): Record<string, unknown> {
    const part = idToken.split(".")[1];
    if (!part) throw new GoogleSignInError("Google returned an unreadable sign-in.");
    try { return JSON.parse(Buffer.from(part, "base64url").toString("utf8")); }
    catch { throw new GoogleSignInError("Google returned an unreadable sign-in."); }
}

export function identityFromIdToken(idToken: string, settings: GoogleSettings, nonce: string, now = Date.now()): GoogleIdentity {
    return identityFromClaims(payload(idToken), settings, claims => claims.nonce === nonce, now);
}

/**
 * The Android app's ID token, from Google's sign-in sheet on the phone, for this server's OAuth client. Its signature
 * must be Google's. The app makes its own nonce, which comes back with the token so the caller can refuse a replay.
 */
export async function verifiedAppIdentity(idToken: string, settings: GoogleSettings, keys: () => Promise<GoogleKey[]>, now = Date.now()) {
    const [head, body, signature] = idToken.split(".");
    if (!head || !body || !signature) throw new GoogleSignInError("Google returned an unreadable sign-in.");
    let header: { alg?: unknown; kid?: unknown };
    try { header = JSON.parse(Buffer.from(head, "base64url").toString("utf8")); }
    catch { throw new GoogleSignInError("Google returned an unreadable sign-in."); }
    const key = header.alg === "RS256" ? (await keys()).find(candidate => candidate.kid === header.kid && candidate.kty === "RSA") : undefined;
    if (!key || !verify("RSA-SHA256", Buffer.from(`${head}.${body}`), createPublicKey({ key, format: "jwk" }), Buffer.from(signature, "base64url")))
        throw new GoogleSignInError("Google's sign-in could not be confirmed.");
    const claims = payload(idToken);
    const identity = identityFromClaims(claims, settings, ({ nonce }) => typeof nonce === "string" && nonce.length >= 16 && nonce.length <= 256, now);
    return { identity, nonce: claims.nonce as string, expires: (claims.exp as number) * 1000 };
}

let cachedKeys: { keys: GoogleKey[]; expires: number } | null = null;
/** Google's signing keys, kept for as long as Google says they may be cached (an hour if it doesn't say). */
export async function googleKeys(request: typeof fetch = fetch, now = Date.now()): Promise<GoogleKey[]> {
    if (cachedKeys && cachedKeys.expires > now) return cachedKeys.keys;
    const response = await request(KEYS, { signal: AbortSignal.timeout(10_000) });
    const body = await response.json().catch(() => null) as { keys?: unknown } | null;
    if (!response.ok || !Array.isArray(body?.keys)) throw new GoogleSignInError("Google's sign-in keys could not be read.");
    const maxAge = Number(/max-age=(\d+)/.exec(response.headers.get("cache-control") ?? "")?.[1] ?? 3600);
    cachedKeys = { keys: body.keys as GoogleKey[], expires: now + Math.min(maxAge, 86_400) * 1000 };
    return cachedKeys.keys;
}

function identityFromClaims(claims: Record<string, unknown>, settings: GoogleSettings, nonceOk: (claims: Record<string, unknown>) => boolean, now: number): GoogleIdentity {
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!ISSUERS.has(String(claims.iss)) || !audience.includes(settings.clientId) ||
        typeof claims.exp !== "number" || claims.exp * 1000 <= now || !nonceOk(claims))
        throw new GoogleSignInError("Google's sign-in could not be confirmed.");
    if (typeof claims.sub !== "string" || !claims.sub || typeof claims.email !== "string" || claims.email_verified !== true)
        throw new GoogleSignInError("Google did not confirm an email address for this account.");
    // The profile photo is only ever an https address on Google's servers; anything else is dropped.
    const picture = typeof claims.picture === "string" && /^https:\/\/[a-z0-9.-]+\.googleusercontent\.com\//i.test(claims.picture) ? claims.picture : null;
    return { subject: claims.sub, email: claims.email.toLowerCase(), name: typeof claims.name === "string" ? claims.name : null, ...(picture && { picture }) };
}

export async function exchangeCode(settings: GoogleSettings, code: string, verifier: string, redirectUri: string,
    request: typeof fetch = fetch): Promise<string> {
    const response = await request(TOKEN, { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ code, code_verifier: verifier, client_id: settings.clientId, client_secret: settings.clientSecret,
            redirect_uri: redirectUri, grant_type: "authorization_code" }), signal: AbortSignal.timeout(15_000) });
    const body = await response.json().catch(() => null) as { id_token?: unknown } | null;
    if (!response.ok || typeof body?.id_token !== "string") throw new GoogleSignInError("Google sign-in could not finish.");
    return body.id_token;
}
