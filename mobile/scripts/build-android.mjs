// Builds the Android debug APK: npm run android (in mobile/), or npm run android from the repo root.
//
//   POKESCOUT_APP_URL    the https address of your Pokescout server, opened at launch (optional:
//                        without it the app asks on first launch, and it can be changed in the app)
//   POKESCOUT_APP_HOSTS  extra hosts the app may open inside itself, comma separated
//                        (default: *.trycloudflare.com, *.ts.net and the host of POKESCOUT_APP_URL)
//
// The APK lands in mobile/android/app/build/outputs/apk/debug/app-debug.apk.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const mobile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";

function appUrl() {
    const value = process.env.POKESCOUT_APP_URL?.trim();
    if (!value) return "";
    const url = new URL(value);
    if (url.protocol !== "https:") throw new Error("POKESCOUT_APP_URL must be an https:// address.");
    return url.origin;
}

const url = appUrl();
const hosts = [...new Set(["*.trycloudflare.com", "*.ts.net", ...(url ? [new URL(url).hostname] : []),
    ...(process.env.POKESCOUT_APP_HOSTS ?? "").split(",").map(host => host.trim()).filter(Boolean)])];

const config = {
    appId: "app.pokescout",
    appName: "Pokescout",
    webDir: "www",
    // The server tells the app's sign-in apart from a browser's by this.
    appendUserAgent: "PokescoutApp/1",
    backgroundColor: "#13121f",
    server: { androidScheme: "https", allowNavigation: hosts, errorPath: "index.html#unreachable" },
    android: { allowMixedContent: false },
};
fs.writeFileSync(path.join(mobile, "capacitor.config.json"), JSON.stringify(config, null, 2) + "\n");
fs.writeFileSync(path.join(mobile, "www", "config.js"), `window.POKESCOUT_DEFAULT_URL = ${JSON.stringify(url)};\n`);
console.log(url ? `Default server: ${url}` : "No default server: the app will ask for one on first launch.");
console.log(`Opens inside the app: ${hosts.join(", ")}`);

function run(command, args, cwd) {
    const result = spawnSync(command, args, { cwd, stdio: "inherit", shell: windows });
    if (result.status !== 0) process.exit(result.status ?? 1);
}

// Gradle needs a JDK. Android Studio ships one; use it unless JAVA_HOME already names another.
if (!process.env.JAVA_HOME) {
    const studio = windows ? "C:\\Program Files\\Android\\Android Studio\\jbr"
        : process.platform === "darwin" ? "/Applications/Android Studio.app/Contents/jbr/Contents/Home" : "/opt/android-studio/jbr";
    if (fs.existsSync(studio)) process.env.JAVA_HOME = studio;
}

if (!fs.existsSync(path.join(mobile, "node_modules", "@capacitor", "android"))) run("npm", ["install"], mobile);
run("npx", ["cap", "sync", "android"], mobile);
const android = path.join(mobile, "android");
run(path.join(android, windows ? "gradlew.bat" : "gradlew"), ["assembleDebug"], android);
const apk = path.join(mobile, "android", "app", "build", "outputs", "apk", "debug", "app-debug.apk");
console.log(`\nAPK: ${apk}`);
