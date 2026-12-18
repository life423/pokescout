import fs from "node:fs/promises";
import path from "node:path";
import { AzureCliCredential } from "@azure/identity";
import { QueueClient } from "@azure/storage-queue";
import { ROOT } from "../lib/paths.ts";
import { trackSharedWork } from "../lib/shared-work.ts";
import { validNotice, type Notice } from "./deletion-notice.ts";
import { activeSellerPrivacy } from "./seller-privacy.ts";

interface Queue {
    receiveMessages(options: { numberOfMessages: number; visibilityTimeout: number }): Promise<{
        receivedMessageItems: { messageId: string; popReceipt: string; messageText: string }[];
    }>;
    deleteMessage(id: string, receipt: string): Promise<unknown>;
}
interface Store {
    acceptNotice(n: Notice): Promise<boolean>;
    sweep(): Promise<{ removed: number }>;
}

export function deletionQueue(url: string) {
    if (!/^https:\/\/[a-z0-9]{3,24}\.queue\.core\.windows\.net\/ebay-deletions$/.test(url))
        throw new Error("Invalid eBay deletion queue URL.");
    return new QueueClient(url, new AzureCliCredential(), { retryOptions: { maxTries: 2, tryTimeoutInMs: 15000 } });
}

export async function pollDeletions(queue: Queue, store: Store = activeSellerPrivacy) {
    const { receivedMessageItems: messages } = await queue.receiveMessages({ numberOfMessages: 16, visibilityTimeout: 600 });
    const accepted = [];
    for (const message of messages) {
        let value: unknown;
        try { value = JSON.parse(message.messageText); } catch { continue; }
        if (!validNotice(value)) continue;
        await store.acceptNotice(value);
        accepted.push(message);
    }
    // A crash anywhere before acknowledgment leaves the message available for
    // redelivery. A duplicate still drains previously interrupted cleanup.
    const removed = accepted.length ? (await store.sweep()).removed : 0;
    for (const message of accepted) await queue.deleteMessage(message.messageId, message.popReceipt);
    if (accepted.length !== messages.length) throw new Error("Unrecognized deletion message retained for review.");
    return { processed: accepted.length, removed };
}

export async function startDeletionPolling(signal: AbortSignal) {
    if (process.env.NODE_TEST_CONTEXT || process.env.CI) return;
    let url = process.env.EBAY_DELETION_QUEUE_URL;
    if (!url) {
        // nosemgrep: ajinabraham.njsscan.generic.hardcoded_secrets.node_secret -- a git-ignored file path, not a secret
        try { url = JSON.parse(await fs.readFile(path.join(ROOT, "secrets", "ebay-queue.json"), "utf8")).url; }
        catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
            throw error;
        }
    }
    const queue = deletionQueue(url ?? "");
    let timer: NodeJS.Timeout;
    async function run() {
        let delay = 300_000;
        try {
            const result = await pollDeletions(queue);
            if (result.processed) console.log("eBay deletion queue processed", result);
            if (result.processed === 16) delay = 1000;
        } catch {
            console.error("eBay deletion queue unavailable or cleanup incomplete. Check Azure CLI sign-in and queue permissions. Retrying in one minute.");
            delay = 60_000;
        }
        if (!signal.aborted) timer = setTimeout(wake, delay).unref();
    }
    function wake() { if (!signal.aborted) void trackSharedWork(run()); }
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
    console.log("eBay deletion queue polling enabled.");
    wake();
}
