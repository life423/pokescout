import { DefaultAzureCredential, type AccessToken } from "@azure/identity";

// Private Azure file storage: `photos` for card photos, `history` for older search records.
// Each has its own account: photos can be recovered for a while after a deletion, but a history
// file rewritten for a seller deletion must not leave its old version behind.
// Sign-in is the app's managed identity when hosted and `az login` on a PC. Neither account
// allows public or shared-key access.
export type Container = "photos" | "history";
export interface PrivateFiles {
    /** The file's bytes, or null when it does not exist. */
    get(path: string): Promise<Buffer | null>;
    put(path: string, bytes: Buffer, type: string): Promise<void>;
}
const SETTINGS = { photos: "POKESCOUT_PHOTO_ACCOUNT", history: "POKESCOUT_HISTORY_ACCOUNT" } as const;
export function storageAccount(container: Container, env: NodeJS.ProcessEnv = process.env) {
    const account = env[SETTINGS[container]]?.trim();
    if (!account) return undefined;
    if (!/^[a-z0-9]{3,24}$/.test(account)) throw Error(`${SETTINGS[container]} is not a valid storage account name.`);
    return account;
}
// Asking for a token on a PC starts the Azure CLI each time, so one is reused until shortly before it expires.
let credential: DefaultAzureCredential | undefined, signIn: Promise<AccessToken> | undefined;
async function accessToken() {
    const current = await signIn?.catch(() => undefined);
    if (current && current.expiresOnTimestamp > Date.now() + 5 * 60_000) return current.token;
    credential ??= new DefaultAzureCredential();
    signIn = credential.getToken("https://storage.azure.com/.default");
    return (await signIn).token;
}

export function privateFiles(container: Container): PrivateFiles {
    async function send(path: string, init: RequestInit & { headers?: Record<string, string> } = {}) {
        const account = storageAccount(container);
        if (!account) throw Error(`Set ${SETTINGS[container]} to use private file storage.`);
        if (!/^[a-z0-9_-]+(?:\/[a-z0-9_-]+)*(?:\.[a-z0-9]+)+$/.test(path)) throw Error("Invalid storage path.");
        return fetch(`https://${account}.blob.core.windows.net/${container}/${path}`, { ...init, redirect: "error", signal: AbortSignal.timeout(60_000),
            headers: { ...init.headers, Authorization: `Bearer ${await accessToken()}`, "x-ms-version": "2023-11-03" } });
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
