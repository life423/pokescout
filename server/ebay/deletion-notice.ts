import { createHash } from "node:crypto";

const fingerprint = (text: string) => createHash("sha256").update(text).digest("hex");
type Fields = Record<string, unknown>;
export function identifiers(seller: Fields) {
    const keys: string[] = [];
    for (const field of ["username", "userId", "eiasToken"]) {
        const value = seller[field];
        if (typeof value === "string" && value.trim()) {
            keys.push(fingerprint(field + ":" + (field === "username" ? value.trim().toLowerCase() : value)));
        }
    }
    return keys;
}

export interface Notice { id: string; identifiers: string[] }

export function notice(notificationId: string, data: Fields): Notice {
    const keys = identifiers(data);
    if (!keys.length) throw new Error("Missing eBay identity.");
    return { id: fingerprint(notificationId), identifiers: keys };
}

export function validNotice(value: unknown): value is Notice {
    const n = value as Notice | null;
    const isHash = (s: unknown) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
    return !!n && isHash(n.id) && Array.isArray(n.identifiers) &&
        n.identifiers.length > 0 && n.identifiers.length <= 3 && n.identifiers.every(isHash);
}
