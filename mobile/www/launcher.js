// Shown when the app can't load Pokescout from the PC (errorPath in capacitor.config.json).
// The app reaches the PC only over the phone's debugging link (adb reverse), never the internet.
(() => {
    const server = window.POKESCOUT_SERVER_URL || "http://localhost:3019";
    document.getElementById("status").textContent = `Can't reach Pokescout at ${new URL(server).host}.`;
    document.getElementById("retry").addEventListener("click", () => location.replace(`${server}/`));
})();
