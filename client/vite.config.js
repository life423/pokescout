import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/** Names the built page after its contents, which include the names of its script and styles, so a tab can tell it has been replaced. */
const pageName = {
    name: "page-name",
    apply: "build",
    transformIndexHtml: { order: "post", handler: html => [{ tag: "meta", injectTo: "head",
        attrs: { name: "pokescout-page", content: createHash("sha256").update(html).digest("hex").slice(0, 16) } }] },
};

// The React client. In development it runs inside the Express server
// (app.ts), so the whole app stays on one port.
export default defineConfig({
    root: fileURLToPath(new URL(".", import.meta.url)),
    plugins: [react(), pageName],
    build: {
        outDir: "dist",
        emptyOutDir: true,
    },
});
