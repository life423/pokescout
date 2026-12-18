import { createHash, randomBytes } from "node:crypto";

// Google sign-in, server side: authorization code flow with PKCE, state and nonce.
// The ID token arrives straight from Google's token endpoint over TLS, so its
// issuer, audience, expiry, nonce and verified email are checked here; its
// signature check is optional for that channel (OpenID Connect Core 3.1.3.7).
const AUTHORIZE = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN = "https://oauth2.googleapis.com/token";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);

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
    const claims = payload(idToken);
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (!ISSUERS.has(String(claims.iss)) || !audience.includes(settings.clientId) ||
        typeof claims.exp !== "number" || claims.exp * 1000 <= now || claims.nonce !== nonce)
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
