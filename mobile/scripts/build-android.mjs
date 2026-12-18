// Builds the Android debug APK: npm run android (in mobile/), or npm run android from the repo root.
//
// The app opens Pokescout from the PC over the phone's USB or wireless debugging link, never the
// internet: with the phone connected, run `adb reverse tcp:3019 tcp:3019` so the phone's
// localhost:3019 is the PC's. POKESCOUT_APP_URL changes the address (http only for localhost).
//
// The APK lands in mobile/android/app/build/outputs/apk/debug/app-debug.apk.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

const mobile = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const windows = process.platform === "win32";

function appUrl() {
    const url = new URL(process.env.POKESCOUT_APP_URL?.trim() || "http://localhost:3019");
    const local = ["localhost", "127.0.0.1"].includes(url.hostname);
    if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error("POKESCOUT_APP_URL must be https://, or http://localhost.");
    return url.origin;
}

const url = appUrl();
const config = {
    appId: "app.pokescout",
    appName: "Pokescout",
    webDir: "www",
    // The server tells the app's sign-in apart from a browser's by this.
    appendUserAgent: "PokescoutApp/1",
    backgroundColor: "#13121f",
    // The app's own page (the "can't reach your PC" screen) lives at app.pokescout, apart from localhost.
    server: { url, hostname: "app.pokescout", androidScheme: "https", errorPath: "index.html" },
    android: { allowMixedContent: false },
};
fs.writeFileSync(path.join(mobile, "capacitor.config.json"), JSON.stringify(config, null, 2) + "\n");
fs.writeFileSync(path.join(mobile, "www", "config.js"), `window.POKESCOUT_SERVER_URL = ${JSON.stringify(url)};\n`);
console.log(`Server: ${url}`);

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
