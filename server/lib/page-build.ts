import { readFileSync } from "node:fs";
import type { RequestHandler } from "express";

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
