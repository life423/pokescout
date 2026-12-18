// Pokescout has one owner. Only the Google account named here can sign in: a
// verified email that matches POKESCOUT_OWNER_EMAIL and, once it is set, the
// account's permanent Google ID in POKESCOUT_OWNER_GOOGLE_SUB. Google can hand an
// email address to a new account after the old one is deleted; the ID never moves.
// With no owner email set, nobody can sign in.

export interface OwnerSettings { email: string | null; subject: string | null }
interface Identity { subject?: string | null; googleSubject?: string | null; email?: string | null }

export function ownerSettings(env: NodeJS.ProcessEnv = process.env): OwnerSettings {
    const email = env.POKESCOUT_OWNER_EMAIL?.trim().toLowerCase() || null;
    const subject = env.POKESCOUT_OWNER_GOOGLE_SUB?.trim() || null;
    return { email: email && /^[^\s@,]+@[^\s@,]+$/.test(email) ? email : null, subject };
}

/** True only for the owner's Google account; false for everyone when no owner is set. */
export function isOwner(identity: Identity | null | undefined, env: NodeJS.ProcessEnv = process.env): boolean {
    const owner = ownerSettings(env);
    if (!identity || !owner.email) return false;
    const subject = identity.subject ?? identity.googleSubject ?? null;
    if (identity.email?.trim().toLowerCase() !== owner.email) return false;
    return owner.subject === null || subject === owner.subject;
}

/** What to fix at start-up, so a locked-out owner knows why. */
export function ownerWarnings(env: NodeJS.ProcessEnv = process.env): string[] {
    const owner = ownerSettings(env);
    if (!owner.email) return ["POKESCOUT_OWNER_EMAIL is not set, so nobody can sign in. Set it to your Google account's email in .env."];
    if (!owner.subject) return ["POKESCOUT_OWNER_GOOGLE_SUB is not set. Sign-in checks the email only until you add your Google account ID."];
    return [];
}
