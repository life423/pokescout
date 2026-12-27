import { readFileSync } from "node:fs";
import path from "node:path";
import type { RequestHandler, Response } from "express";

/** The name the build gave the page (client/vite.config.js): it changes only when the page itself does. */
export function builtPageName(file: string): string | undefined {
    try { return /<meta name="pokescout-page" content="([\w-]+)"/.exec(readFileSync(file, "utf8"))?.[1]; }
    catch { return undefined; }
}
/** Names the page this server has on every answer, so a tab still running an older one can tell (client/src/update.ts). */
export const namePage = (name: string | undefined): RequestHandler => (_req, res, next) => {
    if (name) res.set("X-Pokescout-Page", name);
    next();
};
/** How long a browser may keep each built file. A script's or style's name changes with its contents, and an icon's address carries a version.
 * Without this an open page asks for all six icons again at every step. The page itself is never kept. */
export const keepBuiltFiles = (dist: string) => (res: Pick<Response, "setHeader">, file: string) => {
    const inside = (folder: string) => file.startsWith(path.join(dist, folder) + path.sep);
    const kept = path.basename(file) === "index.html" ? "no-store" : inside("assets") ? "public, max-age=31536000, immutable" : inside("favicon") ? "public, max-age=604800" : undefined;
    if (kept) res.setHeader("Cache-Control", kept);
};
