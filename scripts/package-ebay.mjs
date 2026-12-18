import { build } from "esbuild";
import fs from "node:fs/promises";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { createRequire } from "node:module";

const root = path.resolve(import.meta.dirname, "..");
const stage = path.join(root, ".azure");
await fs.mkdir(stage, { recursive: true });
const dest = await fs.mkdtemp(path.join(stage, "receiver-"));
const require = createRequire(import.meta.url);
try {
    const result = await build({
        absWorkingDir: root, entryPoints: ["server/azure/ebay-function.ts"], bundle: true, platform: "node",
        format: "cjs", target: "node24", external: ["@azure/functions"], metafile: true, minify: true,
        outfile: path.join(dest, "index.cjs"),
    });
    for (const input of Object.keys(result.metafile.inputs)) {
        if (!input.startsWith("node_modules/") && !/^server\/(azure\/ebay-function|ebay\/(app-token|deletion-handler|deletion-notice)|lib\/(http|single-flight))\.ts$/.test(input))
            throw new Error("Unexpected deployment dependency: " + input);
    }
    // Keep the Functions programming model as a package for worker discovery.
    const packages = ["@azure/functions", "@azure/functions-extensions-base", "cookie"];
    const sdk = JSON.parse(await fs.readFile(path.join(root, "node_modules/@azure/functions/package.json"), "utf8"));
    for (const name of packages) {
        const source = name === "cookie" ? path.dirname(require.resolve("cookie/package.json", { paths: [path.join(root, "node_modules/@azure/functions")] })) : path.join(root, "node_modules", name);
        await fs.cp(source, path.join(dest, "node_modules", name), {
            recursive: true, filter: file => !file.endsWith(".map") && !["node_modules", "src", "types"].includes(path.basename(file)),
        });
    }
    await fs.writeFile(path.join(dest, "package.json"), JSON.stringify({
        name: "pokescout-ebay-deletions", version: "1.0.0", private: true, main: "index.cjs",
        engines: { node: "24.x" }, dependencies: { "@azure/functions": sdk.version },
    }));
    await fs.writeFile(path.join(dest, "host.json"), JSON.stringify({
        version: "2.0", extensions: { http: { routePrefix: "" } },
        logging: { logLevel: { default: "Warning" } },
    }));
    const zip = path.join(stage, "receiver.zip");
    await fs.rm(zip, { force: true });
    execFileSync("zip", ["-q", "-r", zip, "."], { cwd: dest });
    console.log("Packaged eBay receiver", (await fs.stat(zip)).size, "bytes");
} finally { await fs.rm(dest, { recursive: true, force: true }); }
