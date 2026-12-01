import type { Request } from "express";

export const DEVICE_COOKIE = "ps_device";

export function cookieValue(req: Request, name: string): string | null {
    for (const part of (req.headers.cookie ?? "").split(";")) {
        const [key, ...value] = part.trim().split("=");
        if (key === name) return value.join("=") || null;
    }
    return null;
}
