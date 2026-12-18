import { ownerSettings } from "./owner.ts";

const emails = (value: string | undefined) => new Set((value ?? "").split(",").map(email => email.trim().toLowerCase()).filter(Boolean));
const listed = (list: Set<string>, email: string | null | undefined) => !!email && list.has(email.trim().toLowerCase());

/** Administrators in POKESCOUT_ADMIN_EMAILS manage the app and search without limits. */
// The owner (owner.ts) is always an administrator.
export const isAdmin = (email: string | null | undefined, env: NodeJS.ProcessEnv = process.env) =>
    listed(emails(env.POKESCOUT_ADMIN_EMAILS), email) || (!!email && email.trim().toLowerCase() === ownerSettings(env).email);

// Owner and staff accounts listed in POKESCOUT_UNLIMITED_EMAILS, and every
// administrator, search without limits. Each search still stops at the app's
// per-search spending cap.
export function unlimitedEmails(env: NodeJS.ProcessEnv = process.env): Set<string> {
    return emails(env.POKESCOUT_UNLIMITED_EMAILS);
}
export const isUnlimited = (email: string | null | undefined, env: NodeJS.ProcessEnv = process.env, flag = false) =>
    flag || listed(unlimitedEmails(env), email) || isAdmin(email, env);
