import { createServer } from "vite";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path";

// Running the browser suite must not replace the development app's optimized
// modules, or a tab still importing react-dom gets a 504 and goes blank.
/** `flip` turns on the hidden Flip page (client/src/components/flips/shown.ts). `sniper` turns on the hidden Sniper page and auction reminders (client/src/sniper/shown.ts). */
export async function fixtureServer(t, { sniper = false, flip = false } = {}) {
    const cacheDir = await mkdtemp(path.resolve("node_modules/.pokescout-browser-"));
    let server;
    t.after(async () => {
        await server?.close();
        await rm(cacheDir, { force: true, recursive: true, maxRetries: 3 });
    });
    server = await createServer({ configFile: false, cacheDir,
        define: { "import.meta.env.VITE_SHOW_SNIPER": JSON.stringify(sniper ? "1" : ""), "import.meta.env.VITE_SHOW_FLIP": JSON.stringify(flip ? "1" : "") },
        // The fixtures import JSX after navigation. Discovering a new React
        // entry then can invalidate URLs already being loaded by Chrome.
        optimizeDeps: {
            noDiscovery: true,
            include: ["react", "react-dom", "react-dom/client", "react/jsx-runtime", "react/jsx-dev-runtime"],
        },
        esbuild: { jsx: "automatic" }, logLevel: "error", server: { host: "127.0.0.1", port: 0, hmr: false } });
    await server.listen();
    // Keep the failing module and status in TAP, even if Chrome reports
    // only "Failed to fetch dynamically imported module" for its parent.
    server.httpServer.prependListener("request", (req, res) => {
        const pathname = req.url.split("?")[0];
        if (!/\.(?:[jt]sx?|mjs|css)$/.test(pathname)) return;
        res.once("finish", () => {
            if (res.statusCode >= 400) t.diagnostic(`Fixture HTTP ${res.statusCode} ${pathname}`);
        });
    });
    return server;
}
