// Owner and staff accounts listed in POKESCOUT_UNLIMITED_EMAILS search without limits.
// Each search still stops at the app's per-search spending cap.
export function unlimitedEmails(env: NodeJS.ProcessEnv = process.env): Set<string> {
    return new Set((env.POKESCOUT_UNLIMITED_EMAILS ?? "").split(",").map(email => email.trim().toLowerCase()).filter(Boolean));
}
export const isUnlimited = (email: string | null | undefined, env?: NodeJS.ProcessEnv, flag = false) => flag || !!email && unlimitedEmails(env).has(email.trim().toLowerCase());
