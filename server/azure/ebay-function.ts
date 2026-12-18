// The only Azure Functions entrypoint. No UI, file store, buyer access or search code.
import { app, type HttpRequest, type HttpResponseInit } from "@azure/functions";
import { ManagedIdentityCredential } from "@azure/identity";
import { QueueClient } from "@azure/storage-queue";
import { deletionHandler, deletionPath } from "../ebay/deletion-handler.ts";
import { notice } from "../ebay/deletion-notice.ts";

function initialize() {
    const queue = new QueueClient(process.env.EBAY_DELETION_QUEUE_URL!,
        new ManagedIdentityCredential({ clientId: process.env.AZURE_CLIENT_ID! }),
        { retryOptions: { maxTries: 2, tryTimeoutInMs: 5000 } });
    return deletionHandler({
        endpoint: process.env.EBAY_DELETION_ENDPOINT!,
        verificationToken: process.env.EBAY_DELETION_VERIFICATION_TOKEN!,
        async accept(id, data) {
            // Keep the work until the local store is available, even after a long absence.
            await queue.sendMessage(JSON.stringify(notice(id, data)), { messageTimeToLive: -1 });
            return true;
        },
        wake() {}, // The local app polls independently.
    });
}

let handler: ReturnType<typeof initialize> | undefined;
async function receive(req: HttpRequest): Promise<HttpResponseInit> {
    const headers = { "Cache-Control": "no-store" };
    try {
        handler ??= initialize();
        if (req.method === "GET") {
            const codes = req.query.getAll("challenge_code");
            const result = codes.length === 1 && handler.challenge(codes[0]);
            return result ? { status: 200, headers, jsonBody: result } : { status: 400, headers };
        }
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers.get("content-type") ?? "")) return { status: 415, headers };
        if (Number(req.headers.get("content-length")) > 32768) return { status: 413, headers };
        const raw = Buffer.from(await req.arrayBuffer());
        return { status: await handler.receive(raw, req.headers.get("x-ebay-signature") ?? undefined), headers };
    } catch {
        // Never expose notifications, credentials or provider responses to logs or callers.
        return { status: 503, headers };
    }
}
app.http("ebayAccountDeletion", {
    authLevel: "anonymous", methods: ["GET", "POST"], route: deletionPath.slice(1), handler: receive,
});
