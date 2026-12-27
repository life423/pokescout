import { AsyncLocalStorage } from "node:async_hooks";
import { readFileSync } from "node:fs";
import { readDataFile } from "../storage/data-file.ts";
import { sqlDocument } from "../storage/documents.ts";
import path from "node:path";
import { DEFAULT_SHIPPING_ZIP, validShippingZip, type ShippingZip } from "../../shared/shipping-zip.ts";
import { Router, type Response } from "express";
import { DATA_DIR } from "../lib/paths.ts";
import { writeJsonAtomic } from "../lib/atomic-json.ts";
import { isOwner } from "../accounts/owner.ts";
import type { Account } from "../accounts/users.ts";

type Destination = { zip: string | null; source: "saved" | "environment" | "default" };
const destinationContext = new AsyncLocalStorage<Destination>();
export { validShippingZip };

/** `environment` is the installation's own ZIP, so only the installation's store may use it. */
export function createShippingDestination(file = path.join(DATA_DIR, "shipping-destination.json"), { environment = true } = {}) {
    function parse(body: string): { zip: string | null } {
        const value = JSON.parse(body);
        if (value?.version !== 1 || !validShippingZip(value.zip)) throw new Error("Invalid shipping destination");
        return { zip: value.zip };
    }
    function missing(error: unknown): Destination {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Your saved shipping destination could not be read. Check it in Settings before researching delivery costs.", { cause: error });
        const zip = environment ? process.env.EBAY_SHIP_TO_ZIP?.trim() : undefined;
        return validShippingZip(zip) ? { zip, source: "environment" } : { zip: DEFAULT_SHIPPING_ZIP, source: "default" };
    }
    async function readSnapshot(): Promise<Destination> {
        try { return { ...parse(await readDataFile(file, "utf8")), source: "saved" }; }
        catch (error) { return missing(error); }
    }
    async function read(): Promise<ShippingZip> {
        const { zip, source } = await readSnapshot();
        return { zip, ...(source === "default" && { isDefault: true as const }) };
    }
    // A search asks for this once per listing, and only this process saves it.
    let local: { zip: string | null; until: number } | undefined;
    function readLocal(): { zip: string | null } {
        if (sqlDocument(file)) throw new Error("Shipping destination must be captured before SQL-backed provider work.");
        if (local && performance.now() < local.until) return { zip: local.zip };
        let zip: string | null;
        try { zip = parse(readFileSync(file, "utf8")).zip; }
        catch (error) { return missing(error); }
        local = { zip, until: performance.now() + 5_000 };
        return { zip };
    }
    return {
        read, readLocal, readSnapshot,
        async save(zip: unknown) {
            if (!validShippingZip(zip)) throw new Error("Enter a US ZIP code, such as 12345 or 12345-6789.");
            await writeJsonAtomic(file, { version: 1, zip });
            local = undefined;
            return { zip };
        },
    };
}

export const shippingDestination = createShippingDestination();
export type ShippingDestinationStore = ReturnType<typeof createShippingDestination>;
/** Each account ships to its own ZIP. The owner's is the installation's, which background work (the sniper, flip watch) uses too. */
export function shippingDestinationFor(account: Pick<Account, "id" | "email" | "googleSubject"> | undefined): ShippingDestinationStore {
    return !account || isOwner(account) ? shippingDestination
        : createShippingDestination(path.join(DATA_DIR, "shipping-destinations", `${account.id}.json`), { environment: false });
}
/** The destination of whoever is signed in on this request. */
export const requestDestination = (res: Response) => shippingDestinationFor(res.locals.account as Account | undefined);
export const configuredShippingZip = () => {
    const snapshot = destinationContext.getStore();
    return snapshot ? snapshot.zip : shippingDestination.readLocal().zip;
};
// Keep header, cache key and normalized quote on one destination even when
// another browser changes the saved preference during a request.
export async function withShippingDestination<T>(work: () => T, store = shippingDestination): Promise<Awaited<T>> {
    const snapshot = destinationContext.getStore();
    return await destinationContext.run(snapshot ?? await store.readSnapshot(), work);
}

export const shippingSource = () => destinationContext.getStore()?.source ?? "unspecified";

export function shippingDestinationRoutes(storeFor: (res: Response) => ShippingDestinationStore = requestDestination) {
    const api = Router();
    api.use((_req, res, next) => { res.set("Cache-Control", "no-store"); next(); });
    api.get("/", async (_req, res) => {
        try { res.json(await storeFor(res).read()); }
        catch { res.status(503).json({ error: "Your shipping destination could not be read. Save your ZIP code again." }); }
    });
    api.put("/", async (req, res) => {
        const zip = typeof req.body?.zip === "string" ? req.body.zip.trim() : null;
        if (!validShippingZip(zip)) { res.status(400).json({ error: "Enter a valid US ZIP code." }); return; }
        try { res.json(await storeFor(res).save(zip)); }
        catch { res.status(503).json({ error: "Your shipping destination could not be saved. Try again." }); }
    });
    return api;
}
