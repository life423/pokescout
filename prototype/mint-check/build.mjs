// Builds the prototype into one HTML file: node prototype/mint-check/build.mjs <output file>
import { readFile, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import react from "@vitejs/plugin-react";
import { build } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url)), target = path.resolve(process.argv[2] ?? "output/mint-check.html");
const { output } = await build({ configFile: false, root, plugins: [react()], logLevel: "warn", build: { write: false, cssCodeSplit: false, assetsInlineLimit: 1e8, modulePreload: false } });
const script = output.find(file => file.type === "chunk").code.replaceAll("</script", "<\\/script");
const css = output.find(file => file.fileName.endsWith(".css")).source;
const html = (await readFile(path.join(root, "index.html"), "utf8")).replace('<script type="module" src="./main.tsx"></script>', () => `<script type="module">${script}</script>`).replace("</head>", () => `<style>${css}</style>\n</head>`);
await mkdir(path.dirname(target), { recursive: true });
await writeFile(target, html);
