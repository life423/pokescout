import { DefaultAzureCredential } from "@azure/identity";

// Private Azure file storage: `photos` for card photos, `history` for older search records.
// Sign-in is the app's managed identity when hosted and `az login` on a PC. The account
// allows no public or shared-key access.
export type Container = "photos" | "history";
export interface PrivateFiles {
    /** The file's bytes, or null when it does not exist. */
    get(path: string): Promise<Buffer | null>;
    put(path: string, bytes: Buffer, type: string): Promise<void>;
}
export const storageAccount = (env: NodeJS.ProcessEnv = process.env) => {
    const account = env.POKESCOUT_STORAGE_ACCOUNT?.trim();
    if (!account) return undefined;
    if (!/^[a-z0-9]{3,24}$/.test(account)) throw Error("POKESCOUT_STORAGE_ACCOUNT is not a valid storage account name.");
    return account;
};
let credential: DefaultAzureCredential | undefined;

export function privateFiles(container: Container): PrivateFiles {
    async function send(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
        const account = storageAccount();
        if (!account) throw Error("Set POKESCOUT_STORAGE_ACCOUNT to use private file storage.");
        if (!/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*(?:\.[a-z0-9]+)+$/.test(path)) throw Error("Invalid storage path.");
        credential ??= new DefaultAzureCredential();
        const { token } = await credential.getToken("https://storage.azure.com/.default");
        return fetch(`https://${account}.blob.core.windows.net/${container}/${path}`, { ...init, redirect: "error", signal: AbortSignal.timeout(60_000),
            headers: { ...init.headers, Authorization: `Bearer ${token}`, "x-ms-version": "2023-11-03" } });
    }
    return {
        async get(path) {
            const response = await send(path);
            if (response.status === 404 && response.headers.get("x-ms-error-code") === "BlobNotFound") return null;
            if (!response.ok) throw Error(`Private file storage answered ${response.status}.`);
            return Buffer.from(await response.arrayBuffer());
        },
        async put(path, bytes, type) {
            const response = await send(path, { method: "PUT", body: new Uint8Array(bytes), headers: { "x-ms-blob-type": "BlockBlob", "Content-Type": type } });
            if (!response.ok) throw Error(`Private file storage answered ${response.status}.`);
        },
    };
}
