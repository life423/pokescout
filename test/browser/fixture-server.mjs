import { createServer } from "vite";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";

// Running the browser suite must not replace the development app's optimized
// modules, or a tab still importing react-dom gets a 504 and goes blank.
export async function fixtureServer(t) {
    const cacheDir = await mkdtemp(path.resolve("node_modules/.pokescout-browser-"));
    let server;
    t.after(async () => {
        await server?.close();
        await rm(cacheDir, { force: true, recursive: true, maxRetries: 3 });
    });
    server = await createServer({ configFile: false, cacheDir,
        optimizeDeps: { include: ["react", "react-dom/client", "react/jsx-runtime"] },
        esbuild: { jsx: "automatic" }, logLevel: "error", server: { host: "127.0.0.1", port: 0, hmr: false } });
    await server.listen();
    return server;
}
