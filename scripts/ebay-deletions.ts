import "dotenv/config";
import { storageBackend } from "../server/storage/config.ts";
import { deletionReceiver } from "../server/ebay/account-deletion.ts";
import { activeSellerPrivacy, scheduleSellerCleanup } from "../server/ebay/seller-privacy.ts";

if (storageBackend() !== "file") throw new Error("Deletion processing requires the active PokéScout file store.");
const port = Number(process.env.EBAY_DELETION_PORT || 3021);
// A supervising process can request an OS-assigned port over IPC. A
// standalone proxy still needs its configured, fixed loopback port.
if (!Number.isInteger(port) || port < (process.send ? 0 : 1) || port > 65535 || !process.env.EBAY_CLIENT_ID?.trim() ||
    !process.env.EBAY_CLIENT_SECRET?.trim()) throw new Error("Check the deletion listener port and production credentials.");
const shutdown = new AbortController();
let wake: () => void;

// Keep the private search UI, account routes and development server off the public proxy.
const app = deletionReceiver({
    endpoint: process.env.EBAY_DELETION_ENDPOINT ?? "",
    verificationToken: process.env.EBAY_DELETION_VERIFICATION_TOKEN ?? "",
    accept: activeSellerPrivacy.accept, wake: () => wake(),
});
const server = app.listen(port, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback address");
    wake = scheduleSellerCleanup(shutdown.signal);
    console.log("eBay deletion receiver listening on loopback port", address.port);
    if (port === 0) process.send?.({ port: address.port });
});
server.requestTimeout = 15_000;
server.headersTimeout = 10_000;

for (const signal of ["SIGINT", "SIGTERM"]) process.once(signal, () => {
    shutdown.abort();
    server.close();
});
